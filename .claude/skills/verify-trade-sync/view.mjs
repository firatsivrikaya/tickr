const names = (trades) => [1, 2].filter((i) => trades[i] > 0).map((i) => 'AB'[i - 1]).join('+') || 'nothing';

const unsent = (outbox) => [1, 2].some((i) => outbox[i] !== -1);

const device = (name, tab) => `${name} shows ${names(tab.trades)}${unsent(tab.outbox) ? ', unsent' : ''}`;

export const title = 'Trade sync: the shortest way to break each rule';

export const state = (v) => {
  const server = v.up ? `Server holds ${names(v.copy.trades)}` : 'Server down';
  return `${server} / ${device('Phone', v.tab[1])} / ${device('Laptop', v.tab[2])}`;
};

export const group = (v) => (v.up ? 'up' : 'down');

export const colors = { up: 'blue', down: 'orange' };

const words = {
  OwnerAdds: 'you add a trade',
  OwnerEdits: 'you edit a trade',
  OwnerDeletes: 'you delete a trade',
  OwnerTakesBackup: 'you take a backup',
  OwnerRestores: 'you restore the backup and the page reloads',
  FinishStart: 'the reloaded page applies the backup',
  PageReloads: 'a page reloads',
  TabShown: 'you come back to the tab',
  RetryFires: 'the retry timer fires',
  ServerAnswersGet: 'the server answers with its trades',
  RequestFails: 'a request fails',
  BadReply: 'a proxy answers in the server’s place',
  TabGetsCopy: 'the device reads the answer and sends what is unsent',
  ServerAppliesChange: 'the server takes a change into memory',
  TabGetsAnswer: 'the device reads the server’s reply',
  StreamConnects: 'the live stream reconnects',
  StreamEvent: 'a live update arrives',
  FileWritten: 'the change reaches the server’s disk and it answers',
  FileWriteFails: 'the server’s disk refuses the write',
  ServerStops: 'the server stops',
  ServerLosesData: 'the server’s file is lost',
  ServerStarts: 'the server starts',
  DeviceGoesOffline: 'a device goes offline',
  DeviceComesOnline: 'a device comes online',
};

export const step = (action) => words[action] ?? action;
