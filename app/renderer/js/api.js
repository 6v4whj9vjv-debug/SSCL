const bridge = window.sscl;

export async function call(channel, payload) {
  const res = await bridge.invoke(channel, payload);
  if (!res || typeof res !== 'object') throw new Error('主进程没有响应');
  if (!res.ok) throw new Error(res.error || '未知错误');
  return res.data;
}

export function onEvent(callback) {
  return bridge.onEvent(callback);
}

export const settings = {
  get: () => call('settings:get'),
  patch: (patch) => call('settings:patch', patch),
};
