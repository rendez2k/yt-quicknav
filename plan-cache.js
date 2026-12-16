/* Shared cache identity; credentials are represented only by presence. */
(() => {
  const storageKey='cutCacheV16';
  const legacyKeys=Array.from({length:15},(_,i)=>'cutCacheV'+(i+1));
  const defaults={cutMessaging:true,cutBoring:true,autoCutPlus:false,aiHighlights:false,aiProvider:'anthropic',aiModel:'claude-haiku-5-5',anthropicKey:'',ollamaModel:'qwen2.5:14b',ollamaUrl:'http://127.0.0.1:11434',jevCuts:false,typesafeKey:'',thoroughAnalysis:false,chapterCuts:true,channelMemory:true,commentSignals:true,visualCheck:true,visualAI:true};
  const key=s=>{
    const ollama=s.aiProvider==='ollama';
    const modelKey=ollama?`ollama:${s.ollamaModel||'qwen2.5:14b'}`:s.aiModel;
    const readyKey=ollama?Boolean(s.ollamaModel||'qwen2.5:14b'):!!s.anthropicKey;
    return JSON.stringify(['v5',s.cutMessaging,s.cutBoring,s.autoCutPlus,s.aiHighlights,modelKey,readyKey,s.jevCuts,!!s.typesafeKey,s.thoroughAnalysis,
      s.chapterCuts!==false,s.channelMemory!==false,s.commentSignals!==false,s.visualCheck!==false,s.visualAI!==false]);
  };
  async function purgeLegacy(local){
    if(typeof local?.remove==='function')try{await local.remove(legacyKeys);}catch{}
  }
  async function reclaimQuota(local,{aggressive=false,extraPatch=null}={}){
    if(!local)return;
    await purgeLegacy(local);
    if(aggressive){
      if(typeof local.remove==='function')try{await local.remove([storageKey,'yqnChannelMemoryV1']);}catch{}
      else try{await local.set({[storageKey]:{},yqnChannelMemoryV1:{channels:{}}});}catch{}
      if(extraPatch)await local.set(extraPatch);
      return;
    }
    let trimmedCache=null;
    try{
      const stored=await local.get(storageKey);
      const cache=stored?.[storageKey];
      if(cache&&typeof cache==='object'){
        const ids=Object.keys(cache).sort((a,b)=>(cache[b]?.ts||0)-(cache[a]?.ts||0));
        if(ids.length>40){
          for(const id of ids.slice(40))delete cache[id];
          trimmedCache=cache;
          if(typeof local.remove==='function')try{await local.remove(storageKey);}catch{}
        }
      }
    }catch{}
    if(extraPatch){
      await local.set(trimmedCache?{[storageKey]:trimmedCache,...extraPatch}:extraPatch);
    }else if(trimmedCache){
      try{await local.set({[storageKey]:trimmedCache});}catch{}
    }
  }
  globalThis.YqnCache={storageKey,legacyKeys,ttl:3*86400000,defaults,key,purgeLegacy,reclaimQuota};
})();
