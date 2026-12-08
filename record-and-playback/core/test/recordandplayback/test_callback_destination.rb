# frozen_string_literal: true

require 'minitest/autorun'
require 'net/http'
require 'openssl'
require 'socket'
require 'stringio'
require 'tmpdir'

require 'recordandplayback'

# Recording callbacks (recording-ready, analytics) post to URLs that come from
# meeting metadata. They must only reach destinations that bbb-web's callback
# URL policy (fetchUrlSupportedProtocols, fetchUrlBlockedExternalHosts,
# fetchUrlAllowedLocalHosts) admits, and connect to the address that was checked,
# whether or not the environment names a proxy.
class TestCallbackDestination < Minitest::Test
  CD = BigBlueButton::CallbackDestination
  RAP_ROOT = File.expand_path('../../..', __dir__)

  DEFAULT_POLICY = CD.policy_from_properties({})

  PROXY_VARIABLES = %w[http_proxy HTTP_PROXY no_proxy NO_PROXY].freeze

  # Accepts connections on a loopback port, answers each with +reply+ and
  # keeps the first line and the Host header of what it received.
  class Listener
    attr_reader :port, :received

    def initialize(reply)
      @server = TCPServer.new('127.0.0.1', 0)
      @port = @server.addr[1]
      @received = []
      @thread = Thread.new do
        loop { answer(@server.accept, reply) }
      rescue IOError
        nil
      end
    end

    def answer(client, reply)
      head = +''
      while (line = client.gets) && line != "\r\n"
        head << line
      end
      client.read(head[/^Content-Length: (\d+)/i, 1].to_i)
      @received << { first_line: head.lines.first.to_s.strip, host: head[/^Host: (.*)\r$/i, 1] }
      client.write(reply)
    ensure
      client.close
    end

    def close
      @server.close
      @thread.join(1)
    end
  end

  OK = "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
  FORBIDDEN = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"

  def setup
    @saved_environment = PROXY_VARIABLES.to_h { |name| [name, ENV.fetch(name, nil)] }
    PROXY_VARIABLES.each { |name| ENV.delete(name) }
    @receiver = Listener.new(OK)
    @proxy = Listener.new(FORBIDDEN)
  end

  def teardown
    @saved_environment.each { |name, value| value.nil? ? ENV.delete(name) : ENV[name] = value }
    @receiver.close
    @proxy.close
  end

  # A host name that never resolves stands for the callback receiver, and the
  # checked address is the receiver's loopback listener.
  def decision(scheme)
    BigBlueButton::CallbackDestination::Decision.new(
      uri: URI.parse("#{scheme}://callback.invalid:#{@receiver.port}/ready"), addresses: ['127.0.0.1']
    )
  end

  def callback_request
    request = Net::HTTP::Post.new('/ready')
    request.set_form_data(signed_parameters: 'token')
    request
  end

  # Resolver seam: a fixed answer per host name, no DNS. IP literals must not
  # reach it.
  def resolver_for(answers)
    calls = []
    resolver = lambda do |host|
      calls << host
      answer = answers.fetch(host) { raise SocketError, "no answer for #{host}" }
      answer.is_a?(Proc) ? answer.call : answer
    end
    [resolver, calls]
  end

  # url, resolver answer for the host (nil when the host is an IP literal),
  # expected reason (nil = admitted), under the default policy.
  POLICY_ROWS = [
    # admitted
    ['https://1.1.1.1/cb', nil, nil],
    ['https://11.0.0.1/cb', nil, nil],
    ['https://172.32.0.1/cb', nil, nil],
    ['https://100.128.0.1/cb', nil, nil],
    ['https://198.20.0.1/cb', nil, nil],
    ['https://223.255.255.254/cb', nil, nil],
    ['https://[2606:4700:4700::1111]/cb', nil, nil],
    ['https://receiver.example/cb?x=1', ['1.1.1.1'], nil],
    ['https://receiver.example:8443/cb', ['1.1.1.1', '2606:4700:4700::1111'], nil],
    # scheme and host
    ['http://1.1.1.1/cb', nil, :scheme],
    ['ftp://1.1.1.1/cb', nil, :scheme],
    ['gopher://1.1.1.1/cb', nil, :scheme],
    ['file:///etc/hosts', nil, :scheme],
    ['https:///cb', nil, :host],
    ['not a url', nil, :malformed],
    # loopback, unspecified, private, link-local (refused by bbb-web too)
    ['https://127.0.0.1/cb', nil, :address],
    ['https://127.1.2.3/cb', nil, :address],
    ['https://0.0.0.0/cb', nil, :address],
    ['https://10.0.0.1/cb', nil, :address],
    ['https://172.16.0.1/cb', nil, :address],
    ['https://172.31.255.255/cb', nil, :address],
    ['https://192.168.1.1/cb', nil, :address],
    ['https://169.254.169.254/cb', nil, :address],
    ['https://[::1]/cb', nil, :address],
    ['https://[::]/cb', nil, :address],
    ['https://[fe80::1]/cb', nil, :address],
    ['https://[fc00::1]/cb', nil, :address],
    ['https://[fd00::1]/cb', nil, :address],
    ['https://[ff02::1]/cb', nil, :address],
    ['https://[::ffff:127.0.0.1]/cb', nil, :address],
    ['https://[::ffff:10.0.0.1]/cb', nil, :address],
    ['https://[2002:7f00:1::]/cb', nil, :address],
    ['https://[64:ff9b::7f00:1]/cb', nil, :address],
    # also refused here, although bbb-web admits them
    ['https://0.1.2.3/cb', nil, :address],
    ['https://100.64.0.1/cb', nil, :address],
    ['https://100.127.255.255/cb', nil, :address],
    ['https://198.18.0.1/cb', nil, :address],
    ['https://198.19.255.255/cb', nil, :address],
    ['https://224.0.0.1/cb', nil, :address],
    ['https://239.255.255.255/cb', nil, :address],
    ['https://240.0.0.1/cb', nil, :address],
    ['https://255.255.255.255/cb', nil, :address],
    ['https://[2001:db8::1]/cb', nil, :address],
    # names are judged by what they resolve to
    ['https://localhost/cb', ['127.0.0.1', '::1'], :address],
    ['https://localhost./cb', ['127.0.0.1'], :address],
    ['https://2130706433/cb', ['127.0.0.1'], :address],
    ['https://0x7f000001/cb', ['127.0.0.1'], :address],
    ['https://mixed.example/cb', ['1.1.1.1', '10.0.0.5'], :address],
    ['https://empty.example/cb', [], :unresolvable],
    ['https://missing.example/cb', -> { raise SocketError, 'nodename nor servname' }, :unresolvable],
    # other spellings of a refused destination
    ['https://1.1.1.1@127.0.0.1/cb', nil, :address],
    ['HTTPS://127.0.0.1/cb', nil, :address],
    ["https://127.0.0.1/cb \n", nil, :address],
    [' https://127.0.0.1/cb', nil, :address],
    ['https://1.1.1.1\\@127.0.0.1/cb', nil, :malformed],
    ['https://[fe80::1%25eth0]/cb', nil, :malformed],
    ['https://[::127.0.0.1]/cb', nil, :address],
    ['javascript:alert(1)', nil, :scheme],
    ['//127.0.0.1/cb', nil, :scheme],
    ['', nil, :scheme],
  ].freeze

  POLICY_ROWS.each_with_index do |(url, answer, reason), index|
    define_method("test_policy_row_#{index.to_s.rjust(2, '0')}") do
      host = CD.parse(url)&.hostname
      resolver, calls = resolver_for(answer.nil? ? {} : { host => answer })
      decision = CD.check(url, policy: DEFAULT_POLICY, resolver: resolver)

      if reason.nil?
        assert(decision.admitted?, "#{url} should be admitted, got #{decision.reason}")
        refute_empty(decision.addresses)
      else
        refute(decision.admitted?, "#{url} should be refused")
        assert_equal(reason, decision.reason, url)
      end
      assert_empty(calls, "#{url} is an IP literal and must not be resolved") if answer.nil?
      assert_operator(calls.size, :<=, 1, "#{url} was resolved more than once")
    end
  end

  def test_admitted_decision_keeps_every_validated_address
    resolver, = resolver_for('receiver.example' => ['1.1.1.1', '2606:4700:4700::1111'])
    decision = CD.check('https://receiver.example/cb', policy: DEFAULT_POLICY, resolver: resolver)

    assert_equal(['1.1.1.1', '2606:4700:4700::1111'], decision.addresses)
  end

  def test_empty_host_is_refused_when_http_is_allowed
    policy = CD.policy_from_properties(fetchUrlSupportedProtocols: 'http,https')

    assert_equal(:host, CD.check('http:///cb', policy: policy).reason)
    assert_equal(:host, CD.check('https:///cb', policy: policy).reason)
  end

  # --- configuration (bbb-web properties) ---

  def test_default_policy_matches_the_shipped_bbb_web_defaults
    assert_equal(%w[https], DEFAULT_POLICY.protocols)
    assert_empty(DEFAULT_POLICY.blocked_hosts)
    assert_empty(DEFAULT_POLICY.allowed_local_hosts)
  end

  def test_http_is_admitted_when_the_protocol_list_allows_it
    policy = CD.policy_from_properties(fetchUrlSupportedProtocols: 'http, HTTPS')

    assert(CD.check('http://1.1.1.1/cb', policy: policy).admitted?)
    assert(CD.check('https://1.1.1.1/cb', policy: policy).admitted?)
    assert_equal(:scheme, CD.check('ftp://1.1.1.1/cb', policy: policy).reason)
  end

  def test_all_or_empty_protocol_list_still_only_allows_http_and_https
    ['all', ''].each do |value|
      policy = CD.policy_from_properties(fetchUrlSupportedProtocols: value)

      assert(CD.check('http://1.1.1.1/cb', policy: policy).admitted?, value)
      assert_equal(:scheme, CD.check('ftp://1.1.1.1/cb', policy: policy).reason, value)
      assert_equal(:scheme, CD.check('file:///etc/hosts', policy: policy).reason, value)
    end
  end

  def test_blocked_host_is_refused_before_resolution
    policy = CD.policy_from_properties(fetchUrlBlockedExternalHosts: 'blocked.example, other.example')
    resolver, calls = resolver_for('Blocked.Example' => ['1.1.1.1'])

    decision = CD.check('https://Blocked.Example/cb', policy: policy, resolver: resolver)

    assert_equal(:blocked_host, decision.reason)
    assert_empty(calls)
  end

  def test_allowed_local_host_admits_internal_addresses_by_name_only
    policy = CD.policy_from_properties(fetchUrlAllowedLocalHosts: 'receiver.internal')
    resolver, = resolver_for('RECEIVER.internal' => ['10.0.0.7'], 'other.internal' => ['10.0.0.7'])

    assert(CD.check('https://RECEIVER.internal/cb', policy: policy, resolver: resolver).admitted?)
    assert_equal(:address, CD.check('https://other.internal/cb', policy: policy, resolver: resolver).reason)
    assert_equal(:address, CD.check('https://10.0.0.7/cb', policy: policy, resolver: resolver).reason)
  end

  def test_allowed_local_host_also_works_for_an_ip_literal
    policy = CD.policy_from_properties(fetchUrlAllowedLocalHosts: '127.0.0.1')

    assert(CD.check('https://127.0.0.1:8443/cb', policy: policy).admitted?)
    assert_equal(:address, CD.check('https://127.0.0.2/cb', policy: policy).reason)
  end

  def test_policy_is_read_from_bbb_web_properties_with_the_override_winning
    Dir.mktmpdir do |dir|
      defaults = File.join(dir, 'bigbluebutton.properties')
      override = File.join(dir, 'bbb-web.properties')
      File.write(defaults, <<~PROPS)
        fetchUrlSupportedProtocols=https
        fetchUrlBlockedExternalHosts=a.example
        fetchUrlAllowedLocalHosts=
      PROPS
      File.write(override, <<~PROPS)
        securitySalt=not-used-here
        fetchUrlSupportedProtocols=http,https
        fetchUrlAllowedLocalHosts=receiver.internal
      PROPS

      policy = CD.policy_from_properties(
        BigBlueButton.read_bbb_web_props([defaults, override, File.join(dir, 'missing.properties')])
      )

      assert_equal(%w[http https], policy.protocols)
      assert_equal(%w[a.example], policy.blocked_hosts)
      assert_equal(%w[receiver.internal], policy.allowed_local_hosts)
    end
  end

  def test_missing_bbb_web_properties_fall_back_to_the_default_policy
    Dir.mktmpdir do |dir|
      policy = CD.policy_from_properties(BigBlueButton.read_bbb_web_props([File.join(dir, 'none.properties')]))

      assert_equal(%w[https], policy.protocols)
    end
  end

  # --- logging ---

  def test_refusal_is_logged_once_without_query_credentials_or_path
    out = StringIO.new
    logger = Logger.new(out)
    decision = CD.check('http://user:pass@127.0.0.1:8080/hook/path?token=abc123&x=1', policy: DEFAULT_POLICY)

    CD.log_refusal(decision, logger)

    lines = out.string.lines
    assert_equal(1, lines.size)
    assert_match(/reason=scheme/, lines.first)
    assert_match(/scheme=http/, lines.first)
    assert_match(/host=127\.0\.0\.1/, lines.first)
    %w[abc123 token pass hook].each { |secret| refute_includes(lines.first, secret) }
  end

  # --- connection ---

  # Minimal HTTP/1.1 receiver on the loopback interface; records each request.
  class Receiver
    attr_reader :port, :requests, :connections

    def initialize(status: 200, headers: {}, ssl_context: nil)
      @server = TCPServer.new('127.0.0.1', 0)
      @port = @server.addr[1]
      @requests = []
      @connections = 0
      @thread = Thread.new do
        loop do
          socket = @server.accept
          @connections += 1
          socket = OpenSSL::SSL::SSLSocket.new(socket, ssl_context).tap(&:accept) if ssl_context
          @requests << read_request(socket)
          head = ["HTTP/1.1 #{status} X", 'Content-Length: 2', 'Connection: close', *headers.map { |k, v| "#{k}: #{v}" }]
          socket.write("#{head.join("\r\n")}\r\n\r\nok")
          socket.close
        rescue OpenSSL::SSL::SSLError, IOError, SystemCallError
          next
        end
      end
    end

    def read_request(socket)
      request_line = socket.gets
      headers = {}
      while (line = socket.gets) && line != "\r\n"
        name, value = line.split(':', 2)
        headers[name.downcase] = value.strip
      end
      body = socket.read(headers['content-length'].to_i)
      { line: request_line.strip, headers: headers, body: body }
    end

    def close
      @thread.kill
      @server.close
    end
  end

  def local_policy(name = 'callback.test')
    CD.policy_from_properties(fetchUrlSupportedProtocols: 'http,https', fetchUrlAllowedLocalHosts: name)
  end

  def test_connects_to_the_validated_address_and_resolves_only_once
    receiver = Receiver.new
    answers = [['127.0.0.1'], ['192.0.2.1']]
    resolver, calls = resolver_for('callback.test' => -> { answers.shift })
    decision = CD.check("http://callback.test:#{receiver.port}/hook?x=1", policy: local_policy, resolver: resolver)
    request = Net::HTTP::Post.new(decision.uri.request_uri)
    request.set_form_data(a: '1')

    response = CD.post(decision, request)

    assert_equal('200', response.code)
    assert_equal(['callback.test'], calls, 'the host must be resolved exactly once')
    assert_equal(1, receiver.requests.size)
    assert_equal('POST /hook?x=1 HTTP/1.1', receiver.requests.first[:line])
    assert_equal("callback.test:#{receiver.port}", receiver.requests.first[:headers]['host'])
    assert_equal('close', receiver.requests.first[:headers]['connection'])
  ensure
    receiver&.close
  end

  def test_next_validated_address_is_tried_when_the_first_refuses_the_connection
    receiver = Receiver.new
    policy = CD.policy_from_properties(fetchUrlSupportedProtocols: 'http', fetchUrlAllowedLocalHosts: 'callback.test')
    resolver, = resolver_for('callback.test' => ['127.0.0.2', '127.0.0.1'])
    decision = CD.check("http://callback.test:#{receiver.port}/hook", policy: policy, resolver: resolver)

    # Nothing listens on 127.0.0.2 at that port, so the first connect is refused.
    response = CD.post(decision, Net::HTTP::Post.new('/hook'))

    assert_equal('200', response.code)
    assert_equal(1, receiver.requests.size)
  ensure
    receiver&.close
  end

  def test_redirect_is_not_followed
    second = Receiver.new
    first = Receiver.new(status: 302, headers: { 'Location' => "http://127.0.0.1:#{second.port}/second" })
    resolver, = resolver_for('callback.test' => ['127.0.0.1'])
    decision = CD.check("http://callback.test:#{first.port}/hook", policy: local_policy, resolver: resolver)

    response = CD.post(decision, Net::HTTP::Post.new('/hook'))

    assert_equal('302', response.code)
    assert_equal(1, first.requests.size)
    assert_equal(0, second.connections)
  ensure
    first&.close
    second&.close
  end

  def test_refused_decision_is_never_sent
    decision = CD.check('http://127.0.0.1:1/hook', policy: DEFAULT_POLICY)

    assert_raises(ArgumentError) { CD.post(decision, Net::HTTP::Post.new('/hook')) }
  end

  # --- TLS: pinning keeps host-name verification ---

  def tls_material(cert_name)
    ca_key = OpenSSL::PKey::RSA.new(2048)
    ca = OpenSSL::X509::Certificate.new
    ca.version = 2
    ca.serial = 1
    ca.subject = ca.issuer = OpenSSL::X509::Name.parse('/CN=test-ca')
    ca.public_key = ca_key.public_key
    ca.not_before = Time.now - 60
    ca.not_after = Time.now + 3600
    ext = OpenSSL::X509::ExtensionFactory.new(ca, ca)
    ca.add_extension(ext.create_extension('basicConstraints', 'CA:TRUE', true))
    ca.add_extension(ext.create_extension('keyUsage', 'keyCertSign,cRLSign', true))
    ca.sign(ca_key, OpenSSL::Digest.new('SHA256'))

    key = OpenSSL::PKey::RSA.new(2048)
    cert = OpenSSL::X509::Certificate.new
    cert.version = 2
    cert.serial = 2
    cert.subject = OpenSSL::X509::Name.parse("/CN=#{cert_name}")
    cert.issuer = ca.subject
    cert.public_key = key.public_key
    cert.not_before = Time.now - 60
    cert.not_after = Time.now + 3600
    ext = OpenSSL::X509::ExtensionFactory.new(ca, cert)
    cert.add_extension(ext.create_extension('subjectAltName', "DNS:#{cert_name}"))
    cert.sign(ca_key, OpenSSL::Digest.new('SHA256'))

    context = OpenSSL::SSL::SSLContext.new
    context.cert = cert
    context.key = key
    store = OpenSSL::X509::Store.new
    store.add_cert(ca)
    [context, store]
  end

  def test_https_verifies_the_certificate_against_the_url_host_name
    context, store = tls_material('callback.test')
    receiver = Receiver.new(ssl_context: context)
    resolver, = resolver_for('callback.test' => ['127.0.0.1'])
    decision = CD.check("https://callback.test:#{receiver.port}/hook", policy: local_policy, resolver: resolver)

    response = CD.post(decision, Net::HTTP::Post.new('/hook'), cert_store: store)

    assert_equal('200', response.code)
    assert_equal("callback.test:#{receiver.port}", receiver.requests.first[:headers]['host'])
  ensure
    receiver&.close
  end

  def test_https_fails_when_the_certificate_names_another_host
    context, store = tls_material('other.test')
    receiver = Receiver.new(ssl_context: context)
    resolver, = resolver_for('callback.test' => ['127.0.0.1'])
    decision = CD.check("https://callback.test:#{receiver.port}/hook", policy: local_policy, resolver: resolver)

    assert_raises(OpenSSL::SSL::SSLError) do
      CD.post(decision, Net::HTTP::Post.new('/hook'), cert_store: store)
    end
    assert_empty(receiver.requests)
  ensure
    receiver&.close
  end

  # --- proxy from the environment ---

  def test_plain_http_goes_to_the_checked_address
    response = BigBlueButton::CallbackDestination.post(decision('http'), callback_request)

    assert_equal('200', response.code)
    assert_equal([{ first_line: 'POST /ready HTTP/1.1', host: "callback.invalid:#{@receiver.port}" }], @receiver.received)
  end

  def test_plain_http_goes_to_the_checked_address_with_a_proxy_in_the_environment
    ENV['http_proxy'] = "http://127.0.0.1:#{@proxy.port}"

    response = BigBlueButton::CallbackDestination.post(decision('http'), callback_request)

    assert_equal('200', response.code)
    assert_equal([{ first_line: 'POST /ready HTTP/1.1', host: "callback.invalid:#{@receiver.port}" }], @receiver.received)
    assert_empty(@proxy.received)
  end

  def test_https_asks_the_proxy_for_the_checked_address
    ENV['http_proxy'] = "http://127.0.0.1:#{@proxy.port}"

    assert_raises(Net::HTTPClientException) do
      BigBlueButton::CallbackDestination.post(decision('https'), callback_request)
    end

    assert_equal(["CONNECT 127.0.0.1:#{@receiver.port} HTTP/1.1"], @proxy.received.map { |request| request[:first_line] })
    assert_empty(@receiver.received)
  end

  # --- every request to a metadata URL goes through the check ---

  def test_scripts_do_not_open_http_connections_directly
    direct = Dir.glob(File.join(RAP_ROOT, '**', 'scripts', '**', '*.rb')).filter_map do |path|
      lines = File.foreach(path, encoding: 'UTF-8').each_with_index.select do |line, _|
        line.match?(/Net::HTTP\.(new|start|post|get)\b/)
      end
      lines.map { |_, index| "#{path.delete_prefix("#{RAP_ROOT}/")}:#{index + 1}" } unless lines.empty?
    end.flatten

    assert_empty(direct, 'these open HTTP connections without BigBlueButton::CallbackDestination')
  end

  CALLBACK_SCRIPTS = %w[
    core/scripts/post_publish/post_publish_recording_ready_callback.rb
    core/scripts/post_events/post_events_analytics_callback.rb
  ].freeze

  def test_callback_scripts_do_not_log_the_query_string_or_the_payload
    logged = CALLBACK_SCRIPTS.flat_map do |script|
      File.foreach(File.join(RAP_ROOT, script), encoding: 'UTF-8').each_with_index.filter_map do |line, index|
        next unless line.match?(/logger\.\w+/)
        next unless line.include?('request_uri') || line.match?(/payload\.to_json(?!\.bytesize)/)

        "#{script}:#{index + 1}"
      end
    end

    assert_empty(logged, 'these log the callback query string or the payload')
  end
end
