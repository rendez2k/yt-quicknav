/* Serialise reservations across tabs; storage is authoritative after worker restarts. */
(() => {
  'use strict';
  const key='yqnUsageV1';
  const legacyCacheKeys=Array.from({length:15},(_,i)=>'cutCacheV'+(i+1));
  let queue=Promise.resolve();

  function normalizeLedger(raw) {
    if (!raw || typeof raw !== 'object' || !raw.entries || typeof raw.entries !== 'object' || Array.isArray(raw.entries)) {
      return {entries:{}};
    }
    return raw;
  }

  function compactLedger(ledger, today, maxEntries = 450) {
    const entries = ledger.entries;
    if (Object.keys(entries).length <= maxEntries) return ledger;
    const next = {};
    const groups = new Map();
    for (const [id, entry] of Object.entries(entries)) {
      if (!entry || typeof entry !== 'object') continue;
      if (entry.status === 'reserved' || entry.usd === null) {
        next[id] = entry;
        continue;
      }
      const calls = Number.isInteger(entry.calls) && entry.calls > 0 ? entry.calls : 1;
      const uncertain = Number.isInteger(entry.uncertain) && entry.uncertain >= 0
        ? entry.uncertain
        : (entry.status !== 'reported' ? calls : 0);
      const gk = `${entry.day}|${entry.videoId}|${entry.status}`;
      const cur = groups.get(gk);
      if (cur) {
        cur.usd = Math.round((cur.usd + (Number(entry.usd) || 0)) * 1e9) / 1e9;
        cur.tokens += Math.max(0, Number(entry.tokens) || 0);
        cur.calls += calls;
        cur.uncertain += uncertain;
      } else {
        groups.set(gk, {
          day: entry.day,
          videoId: entry.videoId,
          model: entry.model,
          usd: Number(entry.usd) || 0,
          status: entry.status,
          tokens: Math.max(0, Number(entry.tokens) || 0),
          calls,
          uncertain,
        });
      }
    }
    let idx = 0;
    for (const [gk, agg] of groups.entries()) next[`agg:${gk}:${idx++}`] = agg;

    const hardCap = Math.max(40, maxEntries * 2);
    const nextIds = Object.keys(next);
    if (nextIds.length > hardCap) {
      const evictable = nextIds
        .filter(k => next[k].status !== 'reserved' && next[k].day !== today)
        .sort((a, b) => String(next[a].day || '').localeCompare(String(next[b].day || '')));
      for (const k of evictable.slice(0, nextIds.length - hardCap)) delete next[k];
    }
    ledger.entries = next;
    return ledger;
  }

  async function saveLedger(ledger, today) {
    compactLedger(ledger, today, 450);
    try {
      await chrome.storage.local.set({[key]:ledger});
      return;
    } catch {
      compactLedger(ledger, today, 0);
      if (globalThis.YqnCache?.reclaimQuota) {
        try {
          await globalThis.YqnCache.reclaimQuota(chrome.storage.local, {aggressive:false, extraPatch:{[key]:ledger}});
          return;
        } catch {}
      } else {
        if (typeof chrome.storage.local.remove === 'function') try { await chrome.storage.local.remove(legacyCacheKeys); } catch {}
        try { await chrome.storage.local.set({[key]:ledger}); return; } catch {}
      }
    }
    compactLedger(ledger, today, 20);
    if (globalThis.YqnCache?.reclaimQuota) {
      await globalThis.YqnCache.reclaimQuota(chrome.storage.local, {aggressive:true, extraPatch:{[key]:ledger}});
      return;
    }
    if (typeof chrome.storage.local.remove === 'function') try { await chrome.storage.local.remove([...legacyCacheKeys,'cutCacheV16','yqnChannelMemoryV1']); } catch {}
    await chrome.storage.local.set({[key]:ledger});
  }

  async function handle(msg) {
    const stored=await chrome.storage.local.get(key),ledger=normalizeLedger(stored?.[key]);
    const today=YqnToolsModel.day();
    const oldest=new Date();oldest.setDate(oldest.getDate()-90);
    const oldestDay=YqnToolsModel.day(oldest);
    for (const [entryId,entry] of Object.entries(ledger.entries)) {
      if (!entry || typeof entry !== 'object' || typeof entry.day !== 'string' || entry.day<oldestDay) delete ledger.entries[entryId];
    }
    const settings=await chrome.storage.sync.get({aiDailyBudget:0,aiVideoBudget:0,jevInputPrice:0});
    // A supplied Jev rate can price earlier unpriced requests without dropping them.
    for (const entry of Object.values(ledger.entries)) if(entry.usd===null && entry.model==='jev-latest' && settings.jevInputPrice>0) {
      entry.usd=YqnToolsModel.estimate(entry.model,entry.bytes,entry.output,settings.jevInputPrice);
      entry.jevRate=settings.jevInputPrice;
    }
    if (msg.type==='yqn-usage-read') return {ok:true,...YqnToolsModel.totals(ledger,msg.videoId,today)};
    if (msg.type==='yqn-usage-reserve') {
      const videoId=typeof msg.videoId==='string'?msg.videoId.slice(0,30):'key-test';
      const totals=YqnToolsModel.totals(ledger,videoId,today);
      const daily=Math.max(0,Number(settings.aiDailyBudget)||0),video=Math.max(0,Number(settings.aiVideoBudget)||0);
      const usd=YqnToolsModel.estimate(msg.model,Math.max(0,Number(msg.bytes)||0),Math.max(0,Number(msg.output)||0),settings.jevInputPrice);
      if ((daily||video) && (usd===null || totals.today.unpriced || totals.video.unpriced)) return {ok:false,error:'AI budget paused: pricing is unknown. Set the Jev input price or use a supported Claude model.'};
      if ((daily && totals.today.usd+usd>daily) || (video && totals.video.usd+usd>video)) return {ok:false,error:'AI budget reached: this request would exceed the daily or per-video estimate limit. Adjust limits in the extension popup.'};
      const id=crypto.randomUUID();
      ledger.entries[id]={day:today,videoId,model:msg.model,usd,status:'reserved',jevRate:settings.jevInputPrice,tokens:0,bytes:msg.bytes,output:msg.output};
      // Keep accounting bounded without discarding current-day reservations. Per-video
      // budgets describe retained usage (90 days), explicitly labelled in the UI.
      await saveLedger(ledger, today);
      return {ok:true,id};
    }
    const entry=ledger.entries[msg.id];
    if (!entry || entry.status!=='reserved') return {ok:true};
    if (msg.cancelledBeforeSend || (msg.unbilledError && !msg.usage)) delete ledger.entries[msg.id];
    else {
      const usd=YqnToolsModel.price(entry.model,msg.usage,entry.jevRate);
      if (usd!==null) { entry.usd=usd;entry.status='reported';entry.tokens=['input_tokens','output_tokens','cache_read_input_tokens','cache_creation_input_tokens'].reduce((s,k)=>s+Math.max(0,Number(msg.usage[k])||0),0); }
      else entry.status='estimated'; // Lost/aborted replies retain the reservation.
    }
    await saveLedger(ledger, today);
    return {ok:true};
  }
  if (typeof chrome.storage?.local?.remove === 'function') {
    queue = queue.then(async () => {
      const stored = await chrome.storage.local.get(key);
      const raw = stored?.[key];
      if (!raw || typeof raw !== 'object' || !raw.entries || Object.keys(raw.entries).length <= 450) return;
      const ledger = normalizeLedger(raw);
      const today = YqnToolsModel.day();
      const oldest = new Date(); oldest.setDate(oldest.getDate() - 90);
      const oldestDay = YqnToolsModel.day(oldest);
      for (const [entryId, entry] of Object.entries(ledger.entries)) {
        if (!entry || typeof entry !== 'object' || typeof entry.day !== 'string' || entry.day < oldestDay) delete ledger.entries[entryId];
      }
      await saveLedger(ledger, today);
    }).catch(() => {});
  }
  chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
    if (!['yqn-usage-read','yqn-usage-reserve','yqn-usage-settle'].includes(msg?.type)) return;
    if (sender.id!==chrome.runtime.id) { reply({ok:false,error:'Unknown extension sender'});return; }
    const job=queue.then(()=>handle(msg));queue=job.catch(()=>{});
    job.then(reply,()=>reply({ok:false,error:'AI usage could not be saved. No new request was authorised.'}));
    return true;
  });
})();
