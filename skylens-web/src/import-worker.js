'use strict'
importScripts('inflate.js','archive.js','library.js')
onmessage = async ({data:file}) => {
  try {
    // Limited storage environments (including ephemeral Windows WebKit)
    // may accept IDB writes but never commit Blob values. Fall back to bytes.
    const binary = typeof navigator.storage?.estimate !== 'function'
    const result = await AtlasZip.inspect(file,(key,at,count,checked,total) =>
      postMessage({key,at,count,checked,total}), {binary})
    const {id,bytes} = result.meta
    if (await AtlasDB.get(id)) { postMessage({duplicate:id}); return }
    const space = await navigator.storage?.estimate?.().catch(() => null)
    if (space && space.quota-space.usage < bytes) throw Error('存储空间不足，请释放空间或选择轻量 ZIP')
    postMessage({saving:true})
    await AtlasDB.add(result)
    postMessage({done:id})
  } catch (e) {
    postMessage({error:e.name === 'QuotaExceededError' ? '浏览器存储空间不足，请释放空间后重试' :
      e.name === 'ConstraintError' ? '该快照已导入' : e.message || '导入失败，请检查 ZIP 文件'})
  }
}
