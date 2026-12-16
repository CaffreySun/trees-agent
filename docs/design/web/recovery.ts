// Presentation rule for the recovery panel. The Core controls eligibility and rechecks guards.
import type { Branch } from '../core/contract.ts'

type Resume = 'continue' | 'drain' | 'resume'
type Choice = {
  action: { kind: Resume, branch: string, guard: string },
  label: string, explanation: string, firstBatch: string[]
}
export function recoveryOptions(b: Branch, canWrite: boolean): Choice[] {
  if (!canWrite) return []
  const shared = b.executionId !== undefined && b.initiator !== b.id
  const choices: Choice[] = []
  for (const {kind,guard} of b.actions) {
    const action = (kind: Resume) => ({kind,branch:b.id,guard})
    if (kind==='continue' && !b.executionId && b.task==='interrupted') {
      choices.push({action:action(kind),label:'继续原工作',firstBatch:[],
        explanation:b.queue.length ? '先按已写入的要求执行一轮，暂不处理排队消息。' : '从已写入的进度继续。'})
    }
    if (kind==='drain' && b.queue.length) {
      choices.push({action:action(kind),label:'恢复处理队列',firstBatch:[...b.queue],
        explanation:shared ? '等共享响应结束，再按顺序接入排队消息。' : '第一轮同时处理原有内容和排队消息。'})
    }
    if (kind==='resume' && !b.queue.length && b.task==='none') {
      choices.push({action:action(kind),label:'解除停止',firstBatch:[],
        explanation:shared ? '仍等共享响应，不接手发起方的任务。' : '恢复为空闲，不会发起请求。'})
    }
  }
  return choices
}
