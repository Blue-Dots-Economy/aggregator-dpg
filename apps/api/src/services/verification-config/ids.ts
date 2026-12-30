/**
 * Id format check for the verification config stores, in `@aggregator-dpg/api`.
 */

/** Text form of a uuid, as Postgres prints it. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether `id` has the text form of a uuid.
 *
 * The stores answer "not found" for any other id, so the database is never
 * asked to compare a `uuid` column with text it cannot parse.
 *
 * @param id - The id to check.
 */
export function isUuid(id: string): boolean {
  return UUID_PATTERN.test(id);
}
