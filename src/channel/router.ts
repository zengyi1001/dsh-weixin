import type { RouteDecision } from './contract.js'

export interface RoutingTarget {
  targetId: string
  title: string
  description: string
  examples: string[]
  projectLabel?: string
  alias?: string
  explicit: boolean
  auto: boolean
  canOpen?: boolean
}

export interface RoutingWait {
  waitId: string
  interactionId: string
  targetId: string
  label: string
  question: string
  expectedAnswers?: string[]
}

export interface RoutingHistoryEntry {
  text: string
  reply?: string
  hasFile?: true
  interactionId?: string
  targetId?: string
}

export interface RoutingClarification {
  text: string
  question: string
  options: { id: string; label: string; targetId: string; interactionId?: string; waitId?: string }[]
}

export interface RoutingInput {
  media?: boolean
  clarification?: RoutingClarification
  text: string
  targets: RoutingTarget[]
  waits: RoutingWait[]
  recent?: RoutingHistoryEntry[]
  conversations?: { interactionId: string; targetId: string; title: string }[]
  defaultCapability?: { title: string; description: string; examples: readonly string[] }
}

/** A Host adapter for the SuperAgent decision step. It has no dispatch handle. */
export interface WeixinChannelRouter {
  decide(input: RoutingInput, signal: AbortSignal): Promise<unknown>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    weixinChannelRouter: WeixinChannelRouter
  }
}

function normalized(text: string): string {
  return text.normalize('NFKC').trim().toLocaleLowerCase().replace(/[。.!！?？]+$/u, '')
}

/** The explicit grant only admits requests that name the capability. It does not select a route. */
export function namesExplicitCapability(text: string, target: RoutingTarget): boolean {
  const key = normalized(text)
  return Boolean(key && [target.title, target.alias && `/${target.alias}`]
    .some(label => label && normalized(label) === key))
}

export function validateRoute(value: unknown, input: RoutingInput): RouteDecision | undefined {
  if (!value || typeof value !== 'object') return undefined
  const decision = value as Record<string, unknown>
  if (input.media) return decision.kind === 'default' ? { kind: 'default' } : undefined
  const ids = new Set(input.targets.filter(target => target.canOpen !== false).map(({ targetId }) => targetId))
  switch (decision.kind) {
    case 'default':
      return { kind: 'default' }
    case 'catalog':
      return { kind: 'catalog' }
    case 'unmatchedBusiness':
      return { kind: 'unmatchedBusiness' }
    case 'repeatClarification':
      return input.clarification?.options.length ? { kind: 'repeatClarification' } : undefined
    case 'confirm':
      if (typeof decision.optionId === 'string' && input.clarification?.options.some(option => option.id === decision.optionId)) {
        return { kind: 'confirm', optionId: decision.optionId }
      }
      break
    case 'invoke':
      if (typeof decision.targetId === 'string' && ids.has(decision.targetId)) {
        return { kind: 'invoke', targetId: decision.targetId }
      }
      break
    case 'continue': {
      if (decision.waitId !== undefined) {
        const wait = input.waits.find(item => item.interactionId === decision.interactionId && item.waitId === decision.waitId)
        if (!wait) break
        const { interactionId, waitId } = wait
        return { kind: 'continue', interactionId, waitId }
      }
      if (typeof decision.interactionId === 'string'
        && input.conversations?.some(item => item.interactionId === decision.interactionId)) {
        return { kind: 'continue', interactionId: decision.interactionId }
      }
      break
    }
    case 'clarify':
    case 'clarifyNewRequest': {
      const active = Boolean(input.clarification?.options.length)
      if (decision.kind === 'clarify' && active) return { kind: 'repeatClarification' }
      if (decision.kind === 'clarifyNewRequest' && !active) break
      for (const wait of input.waits) ids.add(wait.waitId)
      for (const item of input.conversations ?? []) ids.add(item.interactionId)
      if (!Array.isArray(decision.candidateIds)) break
      const candidateIds = [...new Set(decision.candidateIds as unknown[])]
      if (candidateIds.length >= 2 && candidateIds.length <= 8
        && candidateIds.every((id): id is string => typeof id === 'string' && ids.has(id))) {
        return { kind: decision.kind, candidateIds }
      }
      break
    }
  }
  return undefined
}
