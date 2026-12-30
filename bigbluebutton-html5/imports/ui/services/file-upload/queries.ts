import { gql } from '@apollo/client';

export const getFileUploadToken = gql`
  query getFileUploadToken($requestId: uuid!) {
    user_fileUploadToken(where: { requestId: { _eq: $requestId } }) {
      requestId
      token
      errorCode
    }
  }
`;

export default getFileUploadToken;
