import { describe, expect, it } from 'vitest';
import { stockTokens } from './cryptoTokens.ts';

describe('stockTokens', () => {
  it('takes the coins Binance tags as tokenized stocks, each once', () => {
    const products = [
      { b: 'TSLAB', tags: ['bStocks'] },
      { b: 'TSLAB', tags: ['bStocks'] },
      { b: 'GSB', tags: ['bStocks'] },
      { b: 'ARB', tags: ['Layer1_Layer2'] },
      { b: 'SHIB', tags: ['Meme'] },
      { b: 'NONE' },
    ];
    expect(stockTokens(products)).toEqual(['GSB', 'TSLAB']);
  });
});
