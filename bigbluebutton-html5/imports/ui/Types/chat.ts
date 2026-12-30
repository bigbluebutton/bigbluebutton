import { User } from './user';

export interface Chat {
  chatId: string;
  meetingId: string;
  participantId: string;
  public: boolean;
  totalMessages: number;
  totalUnread: number;
  userId: string;
  participant?: User;
  lastSeenAt: string;
  lastMessage: string | null;
  lastMessageMetadata: string | null;
  lastMessageAt: string | null;
  lastMessageDeletedByName: string | null;
  pinnedMessageId: string | null;
  pinnedByUserId: string | null;
  pinnedAt: string | null;
  pinnedBy: {
    name: string;
  } | null;
}
