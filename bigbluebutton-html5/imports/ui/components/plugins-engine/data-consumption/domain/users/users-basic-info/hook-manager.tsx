import { useEffect, useMemo } from 'react';
import * as PluginSdk from 'bigbluebutton-html-plugin-sdk';
import { User, UserBasicInfo } from '/imports/ui/Types/user';
import {
  HookEvents,
} from 'bigbluebutton-html-plugin-sdk/dist/cjs/core/enum';
import { DataConsumptionHooks } from 'bigbluebutton-html-plugin-sdk/dist/cjs/data-consumption/enums';
import { UpdatedEventDetails } from 'bigbluebutton-html-plugin-sdk/dist/cjs/core/types';
import usePreviousValue from '/imports/ui/hooks/usePreviousValue';
import { GeneralHookManagerProps } from '../../../types';
import useUsersBasicInfo from '/imports/ui/core/hooks/useUsersBasicInfo';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import formatUsersBasicInfoDataFromGraphql, { addOwnUser } from './utils';

// Both User and UserBasicInfo have these fields
const projectBasicInfo = (user: Partial<User> | Partial<UserBasicInfo>): Partial<UserBasicInfo> => ({
  userId: user.userId,
  extId: user.extId,
  name: user.name,
  nameSortable: user.nameSortable,
  bot: user.bot,
  role: user.role,
  avatar: user.avatar,
  color: user.color,
  isModerator: user.isModerator,
  presenter: user.presenter,
});

const UsersBasicInfoHookContainer = (prop: GeneralHookManagerProps) => {
  const usersResponse = useUsersBasicInfo(projectBasicInfo);
  const { data: currentUser } = useCurrentUser(projectBasicInfo);
  const usersData = useMemo(() => ({
    ...usersResponse,
    data: addOwnUser(usersResponse.data, currentUser),
  }), [usersResponse, currentUser]);

  const { version } = prop;
  const previousVersion = usePreviousValue(version);

  const updateUsersBasicInfoForPlugin = () => {
    window.dispatchEvent(new CustomEvent<
      UpdatedEventDetails<PluginSdk.GraphqlResponseWrapper<PluginSdk.UsersBasicInfoResponseFromGraphqlWrapper>>
    >(HookEvents.BBB_CORE_SENT_NEW_DATA, {
      detail: {
        data: formatUsersBasicInfoDataFromGraphql(usersData),
        hook: DataConsumptionHooks.USERS_BASIC_INFO,
      },
    }));
  };

  useEffect(() => {
    const previousVersionValue = previousVersion ?? 0;
    if (version > previousVersionValue) {
      updateUsersBasicInfoForPlugin();
    }
  }, [version]);

  useEffect(() => {
    updateUsersBasicInfoForPlugin();
  }, [usersData]);

  return null;
};

export default UsersBasicInfoHookContainer;
