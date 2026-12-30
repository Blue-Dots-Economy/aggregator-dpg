/**
 * String-literal types matching DB enums, for callers that do not import the Drizzle schema.
 */

export type AggregatorActorType = 'aggregator' | 'seeker' | 'provider';

export type AggregatorStatus = 'pending' | 'active' | 'inactive' | 'retired';

/** Types of verification config. `vc` selects the attributes that go into a credential. */
export type VerificationConfigType = 'vc';

/** Lifecycle of a verification config. A retired config is kept but no longer used. */
export type VerificationConfigStatus = 'active' | 'retired';

/** One attribute of a verification config: a key of the profile type's schema and whether it is required. */
export interface VerificationConfigAttribute {
  key: string;
  required: boolean;
}
