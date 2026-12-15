import { answerRules, type RuleRequest } from './ruleHost';

self.onmessage = (e: MessageEvent<RuleRequest>) => self.postMessage(answerRules(e.data));
