import { z } from 'zod'
import {
  choiceConfidence,
  parseDecisionAnswer,
  scoreConfidence,
  type DecisionEvaluation,
  type DecisionQuestion,
  type ProviderCredential
} from '@agentconnect.md/protocol'
import { DecisionProviderError, requestDecision, type DecisionProviderEvaluator } from './provider.js'

const Probability = z.number().min(0).max(1)
const Distribution = z.record(z.string(), Probability)
const ResponseBody = z.object({
  model: z.string().trim().min(1).max(128),
  answers: z
    .object({
      decision: z.discriminatedUnion('type', [
        z.object({ type: z.literal('noul'), noul: Probability }),
        z.object({
          type: z.literal('choice'),
          choice: z.string(),
          probabilities: Distribution,
          confidence: Probability
        }),
        z.object({ type: z.literal('score'), score: z.number(), probabilities: Distribution, confidence: Probability })
      ])
    })
    .strict(),
  usage: z.object({ input_tokens: z.number().int().nonnegative(), output_tokens: z.number().int().nonnegative() })
})

/** TypeSafe's own System One API. */
export const evaluateTypesafe: DecisionProviderEvaluator = (...args) => evaluateSystemOne('v1/systemone', ...args)
/** OpenRouter's Decisions API, which takes and returns the System One shape. */
export const evaluateOpenrouter: DecisionProviderEvaluator = (...args) => evaluateSystemOne('decisions', ...args)

// Providers define `confidence` differently, so Choice and Score confidence is computed here from the distribution.
async function evaluateSystemOne(
  path: string,
  question: DecisionQuestion,
  body: string,
  credentials: ProviderCredential,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
  onRawResponse?: (text: string) => void
): Promise<DecisionEvaluation> {
  const text = await requestDecision(path, body, credentials, signal, fetcher, onRawResponse)
  try {
    const result = ResponseBody.parse(JSON.parse(text) as unknown)
    const answer = result.answers.decision
    let normalized: unknown
    if (answer.type === 'noul') {
      normalized = { type: 'boolean', value: answer.noul >= 0.5, probability: answer.noul }
    } else if (answer.type === 'choice') {
      normalized = {
        type: 'choice',
        value: answer.choice,
        probabilities: answer.probabilities,
        confidence: choiceConfidence(Object.values(answer.probabilities))
      }
    } else {
      if (
        question.type !== 'score' ||
        Object.keys(answer.probabilities).length !== question.criteria.length ||
        question.criteria.some((_, index) => !Object.hasOwn(answer.probabilities, String(index)))
      )
        throw new DecisionProviderError('invalid_response')
      const probabilities = question.criteria.map((_, index) => answer.probabilities[String(index)]!)
      normalized = { type: 'score', value: answer.score, confidence: scoreConfidence(probabilities), probabilities }
    }
    return {
      status: 'answered',
      answer: parseDecisionAnswer(question, normalized),
      model: result.model,
      usage: { inputTokens: result.usage.input_tokens, outputTokens: result.usage.output_tokens }
    }
  } catch {
    signal.throwIfAborted()
    throw new DecisionProviderError('invalid_response')
  }
}
