import { type APIRequestContext, expect, type Page as PlaywrightPage, type TestInfo } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { createMeeting, endMeetings, getApiCallUrl, getChecksum, getRandomInt, requestApiCall } from '../core/helpers';
import { parameters } from '../core/parameters';
import { MultiUsers } from '../user/multiusers';

const uniqueMeetingID = (prefix: string) => `${prefix}-${getRandomInt(1000000, 10000000)}`;

async function createWithParams(request: APIRequestContext, params: Record<string, string>) {
  const { response } = await requestApiCall(request, getApiCallUrl('create', params));
  expect(response.returncode, 'create should succeed').toEqual(['SUCCESS']);
}

async function getMeetingInfo(request: APIRequestContext, meetingID: string) {
  const { response } = await requestApiCall(request, getApiCallUrl('getMeetingInfo', { meetingID }));
  return response;
}

// The guest status a viewer joining with these parameters gets, from the redirect=false answer.
async function guestStatusOnJoin(request: APIRequestContext, meetingID: string, joinParams: Record<string, string>) {
  const { response } = await requestApiCall(
    request,
    getApiCallUrl('join', { fullName: 'Viewer', meetingID, role: 'VIEWER', redirect: 'false', ...joinParams }),
  );
  return response.guestStatus?.[0];
}

export class APIParameters extends MultiUsers {
  // meta_ names are stored lowercased; a name with an underscore after the prefix is dropped.
  static async testMetadataNames(request: APIRequestContext) {
    const meetingID = uniqueMeetingID('metadata-names');
    try {
      await createWithParams(request, {
        name: meetingID,
        meetingID,
        'meta_Mixed-Case': 'mixed',
        meta_plain: 'plain',
        meta_with_underscore: 'underscore',
      });
      const metadata = ((await getMeetingInfo(request, meetingID)).metadata?.[0] || {}) as Record<string, string[]>;
      expect(metadata['mixed-case'], 'should keep a mixed-case name, lowercased').toEqual(['mixed']);
      expect(metadata.plain, 'should keep a plain name').toEqual(['plain']);
      expect(Object.keys(metadata), 'should drop a name with an underscore after the prefix').not.toContain(
        'with_underscore',
      );
    } finally {
      await endMeetings(request, [meetingID]);
    }
  }

  // ALWAYS_ACCEPT_AUTH sends only guests to the waiting room.
  static async testGuestPolicyAlwaysAcceptAuth(request: APIRequestContext) {
    const meetingID = uniqueMeetingID('guest-policy-auth');
    try {
      await createWithParams(request, { name: meetingID, meetingID, guestPolicy: 'ALWAYS_ACCEPT_AUTH' });
      expect(
        await guestStatusOnJoin(request, meetingID, { guest: 'true' }),
        'should make a guest wait (needs authenticatedGuest=true, the bbb-web default)',
      ).toBe('WAIT');
      expect(await guestStatusOnJoin(request, meetingID, {}), 'should admit a viewer who is not a guest').toBe('ALLOW');
    } finally {
      await endMeetings(request, [meetingID]);
    }
  }

  // auth= sets whether the user counts as authenticated, which bbb-web otherwise assumes when guest= is absent.
  // ASK_MODERATOR sends authenticated viewers to the waiting room as well as guests.
  static async testJoinAuthUnderAskModerator(request: APIRequestContext) {
    const meetingID = uniqueMeetingID('join-auth');
    try {
      await createWithParams(request, { name: meetingID, meetingID, guestPolicy: 'ASK_MODERATOR' });
      expect(
        await guestStatusOnJoin(request, meetingID, {}),
        'should make a viewer without guest= wait (needs authenticatedGuest=true, the bbb-web default)',
      ).toBe('WAIT');
      expect(
        await guestStatusOnJoin(request, meetingID, { auth: 'false' }),
        'should admit a viewer with auth=false',
      ).toBe('ALLOW');
      expect(
        await guestStatusOnJoin(request, meetingID, { guest: 'false', auth: 'true' }),
        'should make a viewer with auth=true wait even with guest=false',
      ).toBe('WAIT');
      expect(
        await guestStatusOnJoin(request, meetingID, { guest: 'true', auth: 'false' }),
        'should make a guest wait whatever auth= says',
      ).toBe('WAIT');
    } finally {
      await endMeetings(request, [meetingID]);
    }
  }

  // userdata-<name> reaches getMeetingInfo as the attendee's customdata, under <name>; bbb-web splits the
  // parameter name on '-', so a name that has one more is dropped.
  async testJoinCustomUserdata(page: PlaywrightPage, testInfo: TestInfo, request: APIRequestContext) {
    const meetingID = await createMeeting();
    try {
      await this.initModPage(page, {
        testInfo,
        meetingId: meetingID,
        joinParameter: 'userdata-team_color=blue&userdata-favourite-color=green',
      });
      let customdata: Record<string, string[]> = {};
      await expect
        .poll(
          async () => {
            const attendees = (
              (await getMeetingInfo(request, meetingID)).attendees?.[0] as {
                attendee?: { customdata?: Record<string, string[]>[] }[];
              }
            )?.attendee;
            customdata = attendees?.[0]?.customdata?.[0] ?? {};
            return customdata.team_color;
          },
          { timeout: ELEMENT_WAIT_LONGER_TIME, message: 'should list the userdata value in the customdata' },
        )
        .toEqual(['blue']);
      const kept = ['favourite-color', 'favourite', 'color'].filter((name) => name in customdata);
      expect(kept, 'should drop a userdata name with a dash in it').toEqual([]);
    } finally {
      await endMeetings(request, [meetingID]);
    }
  }

  static async testCreateWithoutNameRefused(request: APIRequestContext) {
    const meetingID = uniqueMeetingID('create-without-name');
    try {
      const { response } = await requestApiCall(request, getApiCallUrl('create', { meetingID }));
      expect(response.returncode, 'should refuse a create without name').toEqual(['FAILED']);
      expect(await getMeetingInfo(request, meetingID), 'should not create the meeting').toMatchObject({
        returncode: ['FAILED'],
      });
    } finally {
      await endMeetings(request, [meetingID]);
    }
  }

  // create, join, isMeetingRunning and end read each parameter as one value, so a repeated one is
  // refused with validationError rather than failing with HTTP 500.
  static async testRepeatedParameterRefused(request: APIRequestContext) {
    const meetingID = uniqueMeetingID('repeated-parameter');
    // getApiCallUrl takes a map, which cannot repeat a key, so these queries are signed by hand
    const signedUrl = (call: string, query: string) =>
      `${parameters.server}/api/${call}?${query}&checksum=${getChecksum(`${call}${query}${parameters.secret}`, parameters.secret!)}`;
    const refusal = (param: string) => ({ key: 'validationError', message: `Param ${param} must not be repeated` });
    const expectRefused = async (call: string, query: string, param: string) => {
      const { status, response } = await requestApiCall(request, signedUrl(call, query));
      expect(status, `${call} should answer the repeated ${param} with HTTP 200`).toBe(200);
      expect(response.returncode, `${call} should refuse the repeated ${param}`).toEqual(['FAILED']);
      expect({ key: response.messageKey?.[0], message: response.message?.[0] }).toEqual(refusal(param));
    };
    try {
      await expectRefused(
        'create',
        `name=${meetingID}&meetingID=${meetingID}&maxParticipants=3&maxParticipants=7`,
        'maxParticipants',
      );
      expect(
        (await getMeetingInfo(request, meetingID)).messageKey,
        'the refused create should not create the meeting',
      ).toEqual(['notFound']);

      await createWithParams(request, { name: meetingID, meetingID });
      await expectRefused('isMeetingRunning', `meetingID=${meetingID}&meetingID=${meetingID}`, 'meetingID');
      await expectRefused('end', `meetingID=${meetingID}&meetingID=${meetingID}`, 'meetingID');
      expect(
        (await getMeetingInfo(request, meetingID)).returncode,
        'the refused end should not end the meeting',
      ).toEqual(['SUCCESS']);

      // A refused join redirects to the logout URL, with the error in its errors parameter.
      const join = await requestApiCall(
        request,
        signedUrl('join', `fullName=Ann&fullName=Bob&meetingID=${meetingID}&role=VIEWER`),
      );
      expect(join.status, 'join should redirect').toBe(302);
      expect(join.redirectErrors, 'join should refuse the repeated fullName').toEqual([refusal('fullName')]);

      // A repeated errorRedirectUrl or logoutURL is refused too, and the redirect goes to its first value.
      for (const param of ['errorRedirectUrl', 'logoutURL']) {
        const first = `https://first.example/${param}`;
        const second = `https://second.example/${param}`;
        const redirected = await requestApiCall(
          request,
          signedUrl(
            'join',
            `fullName=Ann&meetingID=${meetingID}&role=VIEWER` +
              `&${param}=${encodeURIComponent(first)}&${param}=${encodeURIComponent(second)}`,
          ),
        );
        expect(redirected.status, `join should redirect on the repeated ${param}`).toBe(302);
        expect(redirected.location?.split('?')[0], `join should redirect to the first ${param}`).toBe(first);
        expect(redirected.redirectErrors, `join should refuse the repeated ${param}`).toEqual([refusal(param)]);
      }

      // When the first value isn't a URL that parses, the refusal goes to the default logout URL instead.
      for (const param of ['errorRedirectUrl', 'logoutURL']) {
        const redirected = await requestApiCall(
          request,
          signedUrl(
            'join',
            `fullName=Ann&meetingID=${meetingID}&role=VIEWER` +
              `&${param}=${encodeURIComponent('https://first.example/bad path')}` +
              `&${param}=${encodeURIComponent(`https://second.example/${param}`)}`,
          ),
        );
        expect(redirected.status, `join should redirect on the repeated ${param}`).toBe(302);
        expect(redirected.redirectErrors, `join should refuse the repeated ${param}`).toEqual([refusal(param)]);
      }
    } finally {
      await endMeetings(request, [meetingID]);
    }
  }
}
