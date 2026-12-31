import { ServerStream } from '@browser-bunyan/server-stream';
import Auth from '/imports/ui/services/auth';

// Library internals that its type definitions leave out
declare module '@browser-bunyan/server-stream' {
  interface ServerStream {
    records: Record<string, object>;
    currentThrottleTimeout: ReturnType<typeof setTimeout> | null;
    headers: Record<string, string>;
  }
}

// Custom stream that logs to an end-point
export default class ServerLoggerStream extends ServerStream {
  private logTagString: string | null = null;

  private rec: Record<string, unknown> | null = null;

  // Records that were sent and are waiting for a response
  private inFlightRecords: object[] = [];

  constructor(params: {
    enabled: boolean;
    url?: string;
    method?: string;
    throttleInterval?: number;
    flushOnClose?: boolean;
    logTag?: string;
  }) {
    super(params);

    if (params.logTag) {
      this.logTagString = params.logTag;
    }
  }

  // Same as the library's send loop, except that the library also drops the records
  // written while a request was in flight. The library's constructor calls this
  // before the fields above are initialized, so only use them in the callbacks.
  start(options: { method: string; url: string; throttleInterval: number; withCredentials: boolean }) {
    this.currentThrottleTimeout = setTimeout(() => {
      const records = this.recordsAsArray();
      if (!records.length) {
        this.start(options);
        return;
      }

      const xhr = new XMLHttpRequest();
      xhr.onreadystatechange = () => {
        if (xhr.readyState !== XMLHttpRequest.DONE) return;
        // eslint-disable-next-line no-console
        if (xhr.status >= 400) console.warn('Browser Bunyan: A server log write failed');
        this.inFlightRecords = [];
        this.start(options);
      };
      xhr.open(options.method, options.url);
      Object.entries(this.headers).forEach(([name, value]) => xhr.setRequestHeader(name, value));
      xhr.withCredentials = options.withCredentials;
      xhr.send(JSON.stringify(records));
    }, options.throttleInterval);
  }

  // Called when sending, and by the library to flush when the page closes. The flush
  // has to include the pending request, because the browser may cancel it.
  recordsAsArray() {
    this.inFlightRecords = [...this.inFlightRecords, ...super.recordsAsArray()];
    this.records = {};
    return this.inFlightRecords;
  }

  static getUserData() {
    const userInfo: Record<string, unknown> = {
      meetingId: Auth.meetingID,
      requesterUserId: Auth.userID,
      fullname: Auth.fullname,
      confname: Auth.confname,
      externUserID: Auth.externUserID,
      logoutUrl: Auth.logoutURL,
      sessionToken: Auth.sessionToken,
      clientSessionUUID: sessionStorage.getItem('clientSessionUUID') || '0',
    };

    return {
      fullInfo: userInfo,
    };
  }

  write(rec: Record<string, unknown>) {
    const { fullInfo } = ServerLoggerStream.getUserData();

    this.rec = rec;
    if (fullInfo.meetingId != null) {
      this.rec.userInfo = fullInfo;
    }
    this.rec.clientBuild = window.meetingClientSettings?.public?.app?.html5ClientBuild;
    if (this.logTagString) {
      this.rec.logTag = this.logTagString;
    }
    return super.write(this.rec);
  }
}
