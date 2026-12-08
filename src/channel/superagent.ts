import type { RouteDecision } from './contract.js'
import { validateRoute, type RoutingInput, type WeixinChannelRouter } from './router.js'

export class WeixinSuperAgent {
  constructor(private readonly model?: WeixinChannelRouter) {}

  async decide(input: RoutingInput, signal: AbortSignal): Promise<RouteDecision | undefined> {
    if (!this.model) return undefined
    const response = await this.model.decide(structuredClone(input), signal)
    signal.throwIfAborted()
    return validateRoute(response, input)
  }
}
