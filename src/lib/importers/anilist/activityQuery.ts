export const ACTIVITY_QUERY = `
query ActivityHistory($userId:Int!, $page:Int!, $before:Int!, $after:Int!) {
  Page(page:$page, perPage:50) {
    pageInfo { currentPage hasNextPage }
    activities(userId:$userId, type:MEDIA_LIST, sort:ID_DESC,
               createdAt_lesser:$before, createdAt_greater:$after) {
      ... on ListActivity {
        id userId createdAt status progress
        media {
          id type title { romaji english native } format episodes chapters duration
          coverImage { medium } meanScore genres tags { name rank }
          studios { edges { isMain node { name } } }
        }
      }
    }
  }
}`;
