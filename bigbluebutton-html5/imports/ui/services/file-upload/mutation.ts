import { gql } from '@apollo/client';

export const fileUploadRequestTokenMutation = gql`
  mutation FileUploadRequestToken($surface: String!, $requestId: String!, $chatId: String) {
    fileUploadRequestToken(surface: $surface, requestId: $requestId, chatId: $chatId)
  }
`;

export default fileUploadRequestTokenMutation;
