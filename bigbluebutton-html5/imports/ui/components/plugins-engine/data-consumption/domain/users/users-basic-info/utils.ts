import * as PluginSdk from 'bigbluebutton-html-plugin-sdk';
import { UserBasicInfo } from '/imports/ui/Types/user';
import { GraphqlDataHookSubscriptionResponse } from '/imports/ui/Types/hook';

// While hideUserList is on, the server does not list a locked viewer even to themself: the
// permissions of the user list have no own-row clause, as it would split the Hasura cohorts per
// user. The own user comes from user_current, placed where the order by name puts it.
export const addOwnUser = (
  users: Partial<UserBasicInfo>[] | undefined,
  currentUser: Partial<UserBasicInfo> | null | undefined,
): Partial<UserBasicInfo>[] | undefined => {
  if (!users || !currentUser?.userId) return users;
  if (users.some((user) => user.userId === currentUser.userId)) return users;

  const ownName = currentUser.nameSortable ?? '';
  const next = users.findIndex((user) => (user.nameSortable ?? '') > ownName);
  const position = next === -1 ? users.length : next;
  return [...users.slice(0, position), currentUser, ...users.slice(position)];
};

const formatUsersBasicInfoDataFromGraphql = (
  responseDataFromGraphql?: GraphqlDataHookSubscriptionResponse<Partial<UserBasicInfo>[]>,
) => ({
  ...responseDataFromGraphql,
  data: responseDataFromGraphql?.data ? {
    user: responseDataFromGraphql?.data.map((userItem) => ({
      userId: userItem.userId,
      extId: userItem.extId,
      name: userItem.name,
      nameSortable: userItem.nameSortable,
      bot: userItem.bot,
      role: userItem.role,
      avatar: userItem.avatar,
      color: userItem.color,
      isModerator: userItem.isModerator,
      presenter: userItem.presenter,
    })),
  } : undefined,
} as PluginSdk.GraphqlResponseWrapper<PluginSdk.UsersBasicInfoResponseFromGraphqlWrapper>);

export default formatUsersBasicInfoDataFromGraphql;
