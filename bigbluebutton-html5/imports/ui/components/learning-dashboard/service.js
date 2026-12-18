import Auth from '/imports/ui/services/auth';

const appSettings = () => window.meetingClientSettings.public.app;

// The dashboard's URL, also when learningDashboardBase is a path on the client's own server
const dashboardUrl = (learningDashboardBase) => new URL(`${learningDashboardBase}/`, window.location.href);

// The domain two URLs share, '' when they share none
const findCommonDomain = (url1, url2) => {
  // Helper function to extract domain parts in reverse order
  const getDomainParts = (url) => {
    try {
      const { hostname } = new URL(url);
      return hostname.split('.').reverse();
    } catch (e) {
      throw new Error(`Invalid URL format: ${url}`);
    }
  };

  try {
    const domain1Parts = getDomainParts(url1);
    const domain2Parts = getDomainParts(url2);

    // Find common parts starting from the end (TLD)
    const commonParts = [];
    const minLength = Math.min(domain1Parts.length, domain2Parts.length);

    for (let i = 0; i < minLength; i += 1) {
      if (domain1Parts[i] === domain2Parts[i]) {
        commonParts.push(domain1Parts[i]);
      } else {
        break;
      }
    }

    // Return the common parts in correct order
    if (commonParts.length > 0) {
      return commonParts.reverse().join('.');
    }
    return '';
  } catch (error) {
    return '';
  }
};

// Hands the dashboard its access token in a cookie. In a cluster setup the dashboard is on another
// host than the client, so the cookie carries the domain the two share; on another site they share
// none and the cookie never reaches the dashboard, which openLearningDashboardUrl covers.
const setLearningDashboardCookie = (
  token,
  meetingId = Auth.meetingID,
  learningDashboardBase = appSettings().learningDashboardBase,
) => {
  if (!token) return false;
  const lifetime = new Date();
  lifetime.setTime(lifetime.getTime() + (3600000)); // 1h (extends 7d when open Dashboard)
  let cookieString = `ld-${meetingId}=${token}; expires=${lifetime.toUTCString()}; path=/`;
  if (learningDashboardBase && learningDashboardBase.startsWith('http')) {
    const commonDomain = findCommonDomain(learningDashboardBase, window.location.href);
    if (commonDomain !== '') {
      cookieString += `;domain=${commonDomain}`;
    }
  }
  document.cookie = cookieString;
  return true;
};

// Opens the dashboard: with the meeting's access token when there is one (it keeps working after
// the meeting ends), else with the session token. The access token goes in the cookie and, when the
// dashboard is on another origin than the client (a cluster proxy), in the URL as well, as the
// `report` parameter the dashboard reads: a cookie set by the proxy's page does not reach a node on
// another site.
const openLearningDashboardUrl = (
  lang,
  token,
  meetingId = Auth.meetingID,
  sessionToken = Auth.sessionToken,
  learningDashboardBase = appSettings().learningDashboardBase,
) => {
  const url = dashboardUrl(learningDashboardBase);
  url.searchParams.set('meeting', meetingId);
  if (token && setLearningDashboardCookie(token, meetingId, learningDashboardBase)) {
    if (url.origin !== window.location.origin) url.searchParams.set('report', token);
  } else {
    url.searchParams.set('sessionToken', sessionToken);
  }
  url.searchParams.set('lang', lang);
  window.open(url.toString(), '_blank');
};

export default {
  setLearningDashboardCookie,
  openLearningDashboardUrl,
};
