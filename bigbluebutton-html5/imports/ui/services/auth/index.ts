/* eslint-disable no-underscore-dangle */
import { makeVar, ReactiveVar, useReactiveVar } from '@apollo/client';
import Storage from '/imports/ui/services/storage/session';

function getAndRemoveSessionTokenFromUrl() {
  const url = new URL(window.location.href);
  const tokenFromUrl = url.searchParams.get('sessionToken');

  if (!tokenFromUrl) {
    return null;
  }

  url.searchParams.delete('sessionToken');
  window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
  return tokenFromUrl;
}

// Undefined until set: the constructor leaves the stored values alone when the
// session token of the URL is not the stored one.
type Credential = string | null | undefined;

// The cast is an assertion: the storage parses what it reads as JSON, so a
// value made only of digits would come back as a number.
const getStoredItem = (key: string) => Storage.getItem(key) as string | null;

class Auth {
  _loggedIn: ReactiveVar<boolean>;

  _meetingID: Credential;

  _userID: Credential;

  _authToken: Credential;

  _sessionToken?: ReactiveVar<string | null>;

  _logoutURL: Credential;

  _confname: Credential;

  _externUserID: Credential;

  _fullname: Credential;

  _connectionID: Credential;

  uniqueClientSession: Credential;

  constructor() {
    this._loggedIn = makeVar(false);

    const storedSessionToken = getStoredItem('sessionToken');
    const tokenFromUrl = getAndRemoveSessionTokenFromUrl();

    if (tokenFromUrl) {
      this.sessionToken = tokenFromUrl;
    }

    if (
      tokenFromUrl
      && storedSessionToken
      && tokenFromUrl !== storedSessionToken
    ) {
      return;
    }

    this._meetingID = getStoredItem('meetingID');
    this._userID = getStoredItem('userID');
    this._authToken = getStoredItem('authToken');
    this._sessionToken = makeVar(getStoredItem('sessionToken'));
    this._logoutURL = getStoredItem('logoutURL');
    this._confname = getStoredItem('confname');
    this._externUserID = getStoredItem('externUserID');
    this._fullname = getStoredItem('fullname');
    this._connectionID = getStoredItem('connectionID');
  }

  get meetingID(): Credential {
    return this._meetingID;
  }

  set meetingID(meetingID: string | null) {
    this._meetingID = meetingID;
    Storage.setItem('meetingID', this._meetingID);
  }

  set connectionID(connectionId: string | null) {
    this._connectionID = connectionId;
    Storage.setItem('connectionID', this._connectionID);
  }

  get sessionToken(): string | null {
    if (!this._sessionToken) return null;
    return this._sessionToken();
  }

  set sessionToken(sessionToken: string | null) {
    if (this._sessionToken) {
      this._sessionToken(sessionToken);
    } else {
      this._sessionToken = makeVar(sessionToken);
    }
    Storage.setItem('sessionToken', this._sessionToken());
  }

  get userID(): Credential {
    return this._userID;
  }

  set userID(userID: string | null) {
    this._userID = userID;
    Storage.setItem('userID', this._userID);
  }

  get token(): Credential {
    return this._authToken;
  }

  set token(authToken: string | null) {
    this._authToken = authToken;
    Storage.setItem('authToken', this._authToken);
  }

  set logoutURL(logoutURL: string | null) {
    this._logoutURL = logoutURL;
    Storage.setItem('logoutURL', this._logoutURL);
  }

  get logoutURL(): Credential {
    return this._logoutURL;
  }

  set confname(confname: string | null) {
    this._confname = confname;
    Storage.setItem('confname', this._confname);
  }

  get confname(): Credential {
    return this._confname;
  }

  set externUserID(externUserID: string | null) {
    this._externUserID = externUserID;
    Storage.setItem('externUserID', this._externUserID);
  }

  get externUserID(): Credential {
    return this._externUserID;
  }

  set fullname(fullname: string | null) {
    this._fullname = fullname;
    Storage.setItem('fullname', this._fullname);
  }

  get fullname(): Credential {
    return this._fullname;
  }

  get loggedIn() {
    return this._loggedIn();
  }

  set loggedIn(value: boolean) {
    this._loggedIn(value);
  }

  useLoggedIn() {
    return useReactiveVar(this._loggedIn);
  }

  get credentials() {
    return {
      meetingId: this.meetingID,
      requesterUserId: this.userID,
      requesterToken: this.token,
      logoutURL: this.logoutURL,
      sessionToken: this.sessionToken,
      fullname: this.fullname,
      externUserID: this.externUserID,
      confname: this.confname,
    };
  }

  get fullInfo() {
    return {
      sessionToken: this.sessionToken,
      meetingId: this.meetingID,
      requesterUserId: this.userID,
      fullname: this.fullname,
      confname: this.confname,
      externUserID: this.externUserID,
      uniqueClientSession: this.uniqueClientSession,
    };
  }

  set(
    meetingId: string | null,
    requesterUserId: string | null,
    requesterToken: string | null,
    logoutURL: string | null,
    sessionToken: string | null,
    fullname: string | null,
    externUserID: string | null,
    confname: string | null,
  ) {
    this.meetingID = meetingId;
    this.userID = requesterUserId;
    this.token = requesterToken;
    this.logoutURL = logoutURL;
    this.sessionToken = sessionToken;
    this.fullname = fullname;
    this.externUserID = externUserID;
    this.confname = confname;
  }

  clearCredentials<T = void>(value?: T) {
    this.meetingID = null;
    this.userID = null;
    this.token = null;
    this.loggedIn = false;
    this.logoutURL = null;
    this.sessionToken = null;
    this.fullname = null;
    this.externUserID = null;
    this.confname = null;
    this.uniqueClientSession = null;
    return Promise.resolve(value);
  }

  authenticateURL(url: string) {
    let authURL = url;
    if (authURL.indexOf('sessionToken=') === -1) {
      if (authURL.indexOf('?') !== -1) {
        authURL = `${authURL}&sessionToken=${this.sessionToken}`;
      } else {
        authURL = `${authURL}?sessionToken=${this.sessionToken}`;
      }
    }
    return authURL;
  }
}

const AuthSingleton = new Auth();
export default AuthSingleton;
