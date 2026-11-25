/** Largest value of a Postgres `int` column. */
export const INT4_MAX = 2_147_483_647;

/** Money ceiling in satang. Postgres `bigint` holds far more, so every JS number up to here round-trips exactly. */
export const MAX_SATANG = Number.MAX_SAFE_INTEGER;

/**
 * Installment schedules are materialised one slot per installment in the browser, so a database-legal value such as
 * 2 billion would freeze the page. 1,200 is 100 years of monthly installments.
 */
export const MAX_REMAINING_INSTALLMENTS = 1_200;
