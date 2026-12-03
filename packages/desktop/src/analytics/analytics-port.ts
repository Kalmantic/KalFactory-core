export type AnalyticsProperty = string | number | boolean | null;
export type AnalyticsProperties = Readonly<Record<string, AnalyticsProperty>>;

export interface AnalyticsCapture {
  readonly name: string;
  readonly distinctId: string;
  readonly occurredAt: string;
  readonly properties?: AnalyticsProperties;
}

export interface AnalyticsIdentify {
  readonly distinctId: string;
  readonly traits?: AnalyticsProperties;
}

export interface AnalyticsAlias {
  readonly previousDistinctId: string;
  readonly distinctId: string;
}

export interface AnalyticsPort {
  capture(event: AnalyticsCapture): Promise<void>;
  identify(identity: AnalyticsIdentify): Promise<void>;
  alias(mapping: AnalyticsAlias): Promise<void>;
}

export function createNoopAnalyticsPort(): AnalyticsPort {
  return {
    async capture() {},
    async identify() {},
    async alias() {},
  };
}
