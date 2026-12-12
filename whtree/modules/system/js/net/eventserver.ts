/* eslint-disable */
/// @ts-nocheck -- Bulk rename to enable TypeScript validation

const InternetRequester = require('./requester');

class EventServerConnection extends InternetRequester {
  constructor(options) {
    if (!options)
      options = {};

    super(options);
    this.options.url = options.url || '';  //Host url of event server
    this.options.waitlength = options.waitlength || 4 * 60;

    // Last seen server ID
    this.serverId = '';

    // Current subscribed groups
    this.groups = [];

    // Last id per group (unsubscribed groups are reset)
    this.lastIds = {};

    // Active?
    this.active = false;

    // Have response yet?
    this.have_response = false;

    // timeout
    this.timeout = null;

    // Cache defeat
    this.cachecounter = 0;

    // Date of last request
    this.lastrequest = null;

    // Date of last response
    this.lastresponse = null;

    // Last error message
    this.lasterrormessage = '';

    /* Override for wait length. Doubled at every receive of timeout response. Starts
       at 35 seconds, some devices (Galaxy Tab 7) disconnect after 33 secs. Timeout is
       maxed by options.waitlength.
    */
    this.waitlengthoverride = 35;

    this.on("requestend", this.onResponse.bind(this));
  }

  destroy() {
    this.stop();
  }

  destroyConn() {
    this.stopCurrentRequest();
  }

  /// Set groups
  setGroups(groups) {
    // Gather last ids from all surviving groups
    const newLastIds = {};
    for (let i = 0, e = groups.length; i < e; ++i) {
      const groupid = groups[i];
      newLastIds[groupid] = this.lastIds[groupid];
    }

    this.groups = groups;
    this.lastIds = newLastIds;

    if (this.options.log)
      console.log('EventServer: Subscribed to groups: ' + groups);

    this.scheduleRequest();
  }

  /// Start communication
  start() {
    if (this.active)
      return;

    if (this.options.log)
      console.log('EventServer: Starting');

    this.active = true;
    this.scheduleRequest();
  }

  /// (Temporarily) suspend communication. Restart with start. Not tested.
  suspend() {
    if (this.options.log)
      console.log('EventServer: Suspending');

    this.active = false;
    this.destroyConn();
    this.stopCurrentRequest();
  }

  /// Stop communication (kills everyting)
  stop() {
    if (this.options.log)
      console.log('EventServer: Stopping');

    this.destroyConn();
    this.stopCurrentRequest();

    if (this.timeout)
      clearTimeout(this.timeout);

    this.active = false;
    this.have_response = false;
  }

  /// Returns date of last response
  getLastResponseDate() {
    return this.lastresponse;
  }

  addURLparam(url, name, value) {
    url += url.indexOf('?') >= 0 ? '&' : '?';
    return url + encodeURIComponent(name) + '=' + encodeURIComponent(value);
  }

  getGroupListenURL() {
    if (this.waitlengthoverride) {
      if (this.waitlengthoverride > this.options.waitlength) {
        if (this.options.log)
          console.log('EventServer: override timeout not needed anymore');
        this.waitlengthoverride = 0;
      } else if (this.options.log)
        console.log('EventServer: override timeout to ', this.waitlengthoverride);
    } else if (this.options.log)
      console.log('EventServer: no override timeout');

    const timeout = this.waitlengthoverride || this.options.waitlength;

    let url = this.options.url;
    let groups = '';
    for (let i = 0, e = this.groups.length; i !== e; ++i) {
      if (i !== 0)
        groups += ',';

      const groupid = this.groups[i];
      groups += groupid + '/' + (this.lastIds[groupid] || 0);
    }
    url = this.addURLparam(url, 'groups', groups);
    url = this.addURLparam(url, 'timeout', timeout);
    if (this.serverId)
      url = this.addURLparam(url, 'sid', this.serverId);
    return url;
  }

  scheduleRequest() {
    if (this.options.log)
      console.log('EventServer: scheduleRequest');

    if (!this.active) {
      if (this.options.log)
        console.log('EventServer: scheduleRequest aborting, not active');
      this.stopCurrentRequest();
      return;
    }

    this.restartRequest();
  }

  restartRequest() {
    if (this.options.log)
      console.log('EventServer: restartRequest', this.active);

    this.stopCurrentRequest();

    if (!this.active) {
      if (this.options.log)
        console.log('EventServer: restartRequest aborting');
      return;
    }

    // No need to schedule
    if (this.groups.length === 0)
      return;

    let url = this.getGroupListenURL();
    url = this.addURLparam(url, 'lasterror', this.lasterrormessage);

    try {
      if (this.options.log)
        console.log('Eventserver: do request:', url);

      this.startXMLHTTPRequest("get", url, null);
      this.lastrequest = new Date();

      if (this.timeout)
        clearTimeout(this.timeout);
      this.timeout = setTimeout(() => this.restartRequest(), (this.options.waitlength + 10) * 1000);
    } catch (e) {
      if (this.options.log)
        console.log('exception', e.message);
      return;
    }
  }

  onLoadEnd(event) {
    this.onResponse(event);
  }

  onResponse(event) {
    this.have_response = true;

    if (event.success) {
      const decoded = event.responsejson;

      this.lastresponse = new Date();

      if (decoded)
        this.handleReceivedResponse(decoded);
      else
        this.handleRequestError({ message: 'decodeerror' });
    } else
      this.handleRequestError(event);
  }

  handleReceivedResponse(decoded) {
    this.lasterrormessage = '';

    if (decoded) {
      if (this.options.log)
        console.log('EventServer: got response');
      this.serverId = decoded.srvid;

      if (this.timeout)
        clearTimeout(this.timeout);

      if (decoded.msgs.length) {
        for (let i = 0, e = this.groups.length; i < e; ++i)
          this.lastIds[this.groups[i]] = decoded.lid;

        let time = decoded.time;
        if (time < 1000000000000) // Still in seconds format?
          time *= 1000;

        if (this.options.log)
          console.log('EventServer: got messages: ', decoded.msgs);
        setTimeout(() => this.emit('data', { target: this, msgs: decoded.msgs, time: new Date(time) }));
      } else {
        // Got a timeout response, double the wait length override
        this.waitlengthoverride *= 2;
      }
    } else
      console.error('EventServer: Got empty response from eventserver');

    if (this.options.log)
      console.log('EventServer: rescheduling');
    this.scheduleRequest();
  }

  handleRequestError(event) {
    if (this.options.log)
      console.log('EventServer: got error: ' + event.message);

    this.lasterrormessage = event.message;

    if (this.timeout)
      clearTimeout(this.timeout);

    // Retry after 7 seconds. But if the previous request had been running for more than 30 secs, restart immediately
    // (workaround for Galaxyx Tab 7 disconnecting after 33 secs)
    let timeout = 7000;
    if ((new Date() - this.lastrequest) >= 30 * 1000)
      timeout = 1;

    this.timeout = setTimeout(() => this.restartRequest(), timeout);
  }
}

module.exports = EventServerConnection;
