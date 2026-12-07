// One customer review in the same shape for both stores, so agents read one format.

export interface StoreReview {
  id: string;
  author: string | null;
  /** Stars from 1 to 5. */
  rating: number | null;
  /** The review words; on iOS the title and the review joined by a blank line. */
  comment: string | null;
  writtenAt: string | null;
  reply: ReviewReply | null;
}

/** The developer's public reply to a review. */
export interface ReviewReply {
  comment: string;
  repliedAt: string | null;
}
