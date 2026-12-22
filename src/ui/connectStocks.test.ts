// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StockStatus } from '../../shared/stocks';
import { ConnectStocksDialog } from './connectStocks';

const page = new DOMParser().parseFromString(readFileSync('index.html', 'utf8'), 'text/html');

describe('the Alpaca keys window', () => {
  let el: HTMLDialogElement;
  let status: StockStatus;
  const connect = vi.fn(async (_keyId: string, _secret: string) => {});
  const disconnect = vi.fn(async () => {});
  const onChanged = vi.fn();
  const find = <T extends HTMLElement>(selector: string) => el.querySelector<T>(selector)!;
  const open = async () => {
    await new ConnectStocksDialog(el, { status: async () => status, connect, disconnect, onChanged }).open();
  };
  const enter = (keyId: string, secret: string) => {
    find<HTMLInputElement>('[name=keyId]').value = keyId;
    find<HTMLInputElement>('[name=secret]').value = secret;
    find('form').dispatchEvent(new Event('submit', { cancelable: true }));
  };

  beforeEach(() => {
    vi.clearAllMocks();
    el = document.importNode(page.querySelector<HTMLDialogElement>('#connect-stocks')!, true);
    el.showModal = () => el.setAttribute('open', '');
    el.close = () => el.removeAttribute('open');
    document.body.replaceChildren(el);
    status = { configured: true, feed: 'iex' };
  });

  it('connects when there are no keys, with nothing to remove', async () => {
    status = { configured: false };
    await open();
    expect(find('h3').textContent).toBe('Connect US stocks');
    expect(find('[type=submit]').textContent).toBe('Connect');
    expect(find('[data-remove]').hidden).toBe(true);
  });

  it('replaces working keys', async () => {
    await open();
    expect(find('[type=submit]').textContent).toBe('Replace');
    enter('NEWKEY01', 'NEWSECRET');
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalledWith(true));
    expect(connect).toHaveBeenCalledWith('NEWKEY01', 'NEWSECRET');
    expect(el.open).toBe(false);
  });

  it('stays open with the reason when the new keys are refused', async () => {
    connect.mockRejectedValueOnce(new Error('Alpaca rejected these keys.'));
    await open();
    enter('BADKEY01', 'BADSECRET');
    await vi.waitFor(() => expect(find('.connect-error').hidden).toBe(false));
    expect(find('.connect-error').textContent).toBe('Alpaca rejected these keys.');
    expect(find('[type=submit]').textContent).toBe('Replace');
    expect(el.open).toBe(true);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('removes keys only after a second click, and Cancel goes back', async () => {
    await open();
    find('[data-remove]').click();
    expect(find('h3').textContent).toBe('Remove Alpaca keys?');
    find('[data-cancel]').click();
    expect(el.open).toBe(true);
    expect(find('h3').textContent).toBe('Alpaca keys');
    expect(disconnect).not.toHaveBeenCalled();
    find('[data-remove]').click();
    find('[data-remove]').click();
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalledWith(false));
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('says why saved keys stopped working', async () => {
    status = { configured: true, error: 'Alpaca no longer accepts your keys. Paste new ones.' };
    await open();
    expect(find('.connect-state').textContent).toBe('Alpaca no longer accepts your keys. Paste new ones.');
  });
});
