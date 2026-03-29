# ADR-002: Routing architecture — strategy pattern + credential pooling

**Status:** Accepted
**Date:** 2025-01-01
**Author:** @you

---

## Context

The core value of this gateway is intelligently distributing requests across multiple
providers and multiple accounts per provider to maximise available free-tier quota.
We need a routing system that is:

- Swappable at runtime (different strategies for different model aliases)
- Resilient (one failed account must not take down the whole provider)
- Observable (we must know which account served which request)

## Decision

### Strategy pattern for routing algorithms

All routing strategies implement a single interface:

```typescript
interface RoutingStrategy {
  select(candidates: HealthyCredential[]): HealthyCredential;
}
```

Concrete strategies: `RoundRobin`, `LeastLoad`, `CostAware`, `LowestLatency`.
The active strategy is injected at construction time and can be changed via config
without restarting the server.

### Credential pool per provider

Each provider holds an array of `AccountCredential` objects. The `PoolManager`
selects a credential by:
1. Filtering to only healthy (circuit open = excluded) credentials
2. Filtering to credentials with remaining quota
3. Delegating the final pick to the active `RoutingStrategy`

### Circuit breaker per credential

Each credential has an independent `CircuitBreaker` with three states:
- **Closed** (normal): requests pass through
- **Open** (tripped): requests skip this credential; breaker resets after N seconds
- **Half-open** (testing): one probe request; success closes, failure re-opens

Threshold and reset interval are configurable per environment.

## Consequences

- Adding a new routing algorithm = one new file implementing `RoutingStrategy`
- Adding a new provider = one new file implementing `ProviderAdapter`
- A single bad API key never affects other keys for the same provider
- All routing decisions are logged with the credential ID for traceability
