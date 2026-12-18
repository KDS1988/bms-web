window.createRestreams = function({h,api,S,range,canEdit,toast}) {
  const headers = [["1","2","3","4","5","6","7","8","9","10","11","12","13","14","15","16","17","18","19","20","21","22","23","24","25\nПротокол SRT LISTENER\nРазрешение 1920x1080\nBitrate, Мбс 8\nFPS 50p\nGOP 2\nAudiobitrate (Кбс) 192\nАудио канал 2\nВидеокодек h.264\nДискредитация 48 кГц","26","27","28","29\nПротокол RTMP\nРазрешение 1920x1080\nBitrate, Мбс 6\nFPS 50p\nGOP 2\nAudiobitrate (Кбс) 192\nАудио канал 2\nВидеокодек h.264\nДискредитация 48 кГц","30","31","32\nПротокол SRT CALLER\nРазрешение 1920x1080\nBitrate, Мбс 8\nFPS 50p\nGOP 2\nAudiobitrate (Кбс) 192\nАудио канал 2\nВидеокодек h.264\nДискредитация 48 кГц","\nесли RTMP – ввести вручную\n33","34","35","36","37\nПротокол RTMP\nРазрешение 1920x1080\nVideobitrate 5000 kb/s\nFPS 25p\nAAC GOP 2\nAudiobitrate 192 kb/s\nВидеокодек h.264\nДискредитация 48 кГц\nLatency 1000","38","39","40\nПротокол RTMP\nРазрешение 1920x1080\nBitrate, Мбс 6\nFPS 50p\nGOP 2\nAudiobitrate (Кбс) 192\nАудио канал 2\nВидеокодек h.264\nДискредитация 48 кГц","41","42","43\nПротокол RTMP\nРазрешение 1920x1080\nBitrate, Мбс 6\nFPS 50p\nGOP 2\nAudiobitrate (Кбс) 192\nАудио канал 2\nВидеокодек h.264\nДискредитация 48 кГц","44","45","46","47\nПротокол RTMP\nРазрешение 1920x1080\nBitrate, Мбс 5\nFPS 25p\nGOP 2\nAudiobitrate (Кбс) 192\nАудио канал 2\nВидеокодек h.264\nДискредитация 48 кГц","48\nПротокол RTMP\nРазрешение 1920x1080\nBitrate, Мбс 6\nFPS 50p\nGOP 2\nAudiobitrate (Кбс) 192\nАудио канал 2\nВидеокодек h.264\nДискредитация 48 кГц","49","50","51","52\nпо ТЗ","53","54","55\nSRT CALLER\nРазрешение 1920x1080\nLatency 1000\nVideobitrate 6000-8000 kb/s\nFPS 50p\nAAC GOP 2\nAudiobitrate 192 kb/s\nВидеокодек h.264","56","57","58","59","60","61","62","63"],["","","","","","","","","","","","","","","","","","","","","ВХ ПОТОК","","","","ИСХ SRT","","","","ИСХ RTMP","","","ИСХ ТРИКОЛОР","","","","","ИСХ ИНВЕНТОС","","","ИСХ СОЦСЕТИ ЛИГА","","","ИСХ SRT/RTMP рег.тв","","","","ИСХ SL","ИСХ SRT/RTMP рег.тв2","","","","ИСХ СОЦСЕТИ КЛУБ","","","ИСХ КП","","","","тех.столбцы","","","",""],["студия","ПК","дата","формат","старт эфира","старт события","конец эфира","лига","тур","хозяева","гости","производство","ТЗ для бригады","менеджер","ВР","ВР","графика","кабинка","комментатор1","комментатор2","тип потока","Hostname/URL","Passphrase/Key","порты с 1 по 4","тип потока","Hostname","Passphrase","Port","тип потока","URL","Key","тип потока","URL/HOSTNAME","KEY/PORT","login","password/port","тип потока","URL","Key","поток","ссылка на трансу","Key","тип потока","URL","Key","Passphrase","тип потока","тип потока","URL","Key","Passphrase","тип потока","URL","Key","поток","Hostname","Passphrase","Port","","SL KEY","","League","ID услуги"]];
  const styles = [["ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffffb","ffffffb","ffffff","ffffff","ffffffb","ffffff","ffffff","00ff00b","ffffffb","ffffff","ffffff","ffffff","e06666b","ffffff","ffffff","4a86e8b","ffffff","ffffff","ff0000b","ffffff","ffffff","ffffff","9900ffb","ff0000b","ffffff","ffffff","ffffff","ff00ffb","ffffff","ffffff","ff9900b","ffffff","ffffff","ffffff","434343","ffffff","ffffff","ffffff","ffffff"],["ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffff","ffffffb","ffffffb","ffffff","ffffff","ffffffb","ffffffb","ffffff","ffffff","ffffffb","ffffff","ffffff","00ff00b","ffffffb","ffffff","ffffff","ffffff","e06666b","ffffff","ffffff","4a86e8b","ffffff","ffffff","ff0000b","ffffff","ffffff","ffffff","9900ffb","ff0000b","ffffff","ffffff","ffffff","ff00ffb","ffffff","ffffff","ff9900b","ffffff","ffffff","ffffff","434343","ffffff","ffffff","ffffff","ffffff"],["6d9eebb","6d9eebb","ffff00b","ffff00b","ffffffb","ffff00b","ffffffb","ffff00b","ffff00b","ffff00b","ffff00b","ffff00b","ffffffb","ffffffb","ffff00b","ffff00b","ffff00b","ffff00b","ffff00b","ffff00b","ffff00b","ffffffb","ffffffb","ffffffb","ffff00b","ffffffb","ffffffb","ffffffb","ffff00b","ffffffb","ffffffb","ffff00b","ffffffb","ffffffb","ffffffb","ffffffb","ffff00b","ffffffb","ffffffb","ffff00b","ffffffb","ffffffb","ffff00b","ffffffb","ffffffb","ffffffb","ffff00b","ffff00b","ffffffb","ffffffb","ffffffb","ffff00b","ffffffb","ffffffb","ffff00b","ffffffb","ffffffb","ffffffb","434343b","ffffffb","ffffff","ffffffb","ffffffb"]];
  const root = document.getElementById('view-restreams');
  const widths = [112,62,106,116,83,90,84,160,65,194,194,145,185,158,70,172,140,90,165,165];
  const sizes = headers[2].map((label,i)=>widths[i] || (/поток/.test(label)?114:/Port|порт/.test(label)?100:160));
  const groups = headers[1].flatMap((label,i)=>label?[i]:[]);
  const locked = [3,5,16,63], automatic = [1,3,4,5,6,7,8,10,11,13,14,15,16,19,20,62,63];
  const grid = h('div',{class:'rs-grid',tabindex:0});
  let seq=0, revision=0, saving=0, month='', data, expanded=false;
  const status = h('span',{class:'muted','aria-live':'polite'});
  const search = h('input',{type:'search',placeholder:'Лига, команда, ID услуги',oninput:filter});
  const jump = h('select',{'aria-label':'Раздел таблицы',onchange:()=>{
    const i=Number(jump.value);
    grid.scrollLeft = i ? sizes.slice(0,i).reduce((a,b)=>a+b,0)-frozenWidth() : 0;
  }},[0,...groups].map(i=>h('option',{value:String(i)},headers[1][i]||'Мероприятие')));
  function frozenWidth(){return sizes.slice(0,freezeCount()).reduce((a,b)=>a+b,0)}
  function freezeCount(){return innerWidth>1540?10:innerWidth>850?3:0}
  const expand = h('button',{onclick:()=>{
    expanded=!expanded; grid.classList.toggle('rs-full',expanded);
    expand.textContent=expanded?'Свернуть параметры':'Параметры потоков';
  }},'Параметры потоков');
  root.append(h('div',{class:'rs-bar'},search,jump,expand,status),grid);
  function filter(){
    const q=search.value.toLowerCase().trim();
    for(const tr of grid.querySelectorAll('tbody tr')) tr.hidden=!tr.dataset.search.includes(q);
  }
  function position(i){
    return i<10?'--rs-left:'+sizes.slice(0,i).reduce((a,b)=>a+b,0)+'px;':'';
  }
  function head(){
    return h('thead',null,headers.map((row,r)=>h('tr',null,row.map((label,i)=>{
      if(r===1 && i>=20 && !label) return null;
      const span=r===1 && label?(groups.find(n=>n>i)??63)-i:1;
      const style=styles[r][i];
      const title=r===2 && i===15?'Из вкладки СТУДИИ':r===2 && i===4?'Старт события минус формат':r===2 ? (locked.includes(i+1)?'БМС · только чтение':automatic.includes(i+1)?'БМС · можно уточнить вручную':'Ручной ввод') : label;
      return h('th',{colspan:span,title,style:position(i)+'background:#'+style.slice(0,6)+';font-weight:'+(style.length>6?700:400)+';color:'+(style.startsWith('434343')?'white':'black')},
        h('div',null,r===0 && i===32 ? '33\nесли RTMP – ввести вручную' : label));
    }))));
  }
  const choices={4:[5,10,15,20,30,35,45,60].map(n=>'за '+n+' мин'),15:['да','нет'],18:['да','нет']};
  function cell(row,col,edits,editor){
    const auto=String(row.auto[col]||'');
    const td=h('td',{style:position(col-1)});
    const hidden=!editor && col>=21 && col<=61;
    function paint(){
      const value=restreamValue(row.auto,edits,col);
      td.className=hidden?'rs-hidden':!locked.includes(col)&&edits[col]?'rs-own':value?'rs-auto':'';
      td.textContent=hidden?'':value;
      td.title=hidden?'Только для редакторов':(col===16?'СТУДИИ':col===5?'Старт события минус формат':edits[col]?'Вручную · очистите для сброса':auto?'БМС':'Ручной ввод')+(value?'\n'+value:'');
      if(col===13 && /^https?:\/\//i.test(value)) td.replaceChildren(h('a',{href:value,target:'_blank',rel:'noopener noreferrer'},'Открыть ТЗ ↗'));
      if(row.cancelled && col===1) td.prepend('Отмена · ');
      if(editor && choices[col]){
        const select=h('select',{'aria-label':headers[2][col-1]+' ('+col+')'},
          h('option',{value:''},auto?'Авто · '+auto:'—'),
          choices[col].map(v=>h('option',{value:v},v)));
        if(value && !choices[col].includes(value)) select.append(h('option',{value,disabled:true},value));
        select.value=value;
        select.onchange=()=>save(select.value,select);
        td.replaceChildren(select);
      }
    }
    async function save(value,control){
      const previous=edits[col]||'';
      if(value===previous)return paint();
      saving++;revision++;td.classList.add('rs-saving');control.disabled=true;
      try{
        await api('/api/restreams',{method:'POST',body:{id:row.id,col,value,previous},timeout:15000});
        edits[col]=value;
        paint();
        if(col===4 || col===6) td.parentElement?.cells[4].replaceWith(cell(row,5,edits,editor));
      }catch(e){paint();toast('Не сохранено. '+e.message,true);}
      finally{saving--;revision++;td.classList.remove('rs-saving');}
    }
    paint();
    if(!editor || locked.includes(col) || choices[col]) return td;
    td.tabIndex=0;
    function edit(){
      if(td.querySelector('input') || td.classList.contains('rs-saving')) return;
      const previous=edits[col]||'', initial=previous||auto;
      const input=h('input',{maxlength:1500,'aria-label':headers[2][col-1]||String(col)});
      input.value=initial;
      input.onkeydown=e=>{
        if(e.key==='Escape') input.value=initial;
        if(['Escape','Enter'].includes(e.key)) {e.preventDefault();input.blur();td.focus();}
      };
      input.onblur=async()=>{
        const value=input.value.trim();
        if(value===initial || (!previous && !value)) return paint();
        await save(value,input);
      };
      td.replaceChildren(input);input.focus();input.select();
    }
    td.onclick=e=>{if(!e.target.closest('a'))edit()};
    td.onkeydown=e=>{if(e.target===td && e.key==='Enter')edit()};
    return td;
  }
  function render(){
    const editor=canEdit('restreams');
    const rows=data.rows.map(row=>{
      const edits=data.edits[row.id]||{};
      const text=[3,8,10,11,14,16,19,20,63].map(k=>restreamValue(row.auto,edits,k)).join(' ').toLowerCase();
      return h('tr',{'data-search':text,class:row.cancelled?'cancelled':''},
        sizes.map((_,i)=>cell(row,i+1,edits,editor)));
    });
    const table=h('table',{style:'width:'+sizes.reduce((a,b)=>a+b,0)+'px'},
      h('colgroup',null,sizes.map(w=>h('col',{style:'width:'+w+'px'}))),head(),h('tbody',null,rows));
    const {scrollLeft,scrollTop}=grid;
    grid.replaceChildren(table);
    if(!rows.length)grid.append(h('p',null,'За выбранный месяц ретрансляций не найдено.'));
    grid.scrollLeft=scrollLeft;grid.scrollTop=scrollTop;
    filter();
  }
  function clear(){
    seq++;month='';data=null;grid.replaceChildren();search.value='';status.textContent='';
  }
  async function load(){
    if(month!==S.month){clear();month=S.month;jump.value='0';}
    const request=++seq, version=revision;
    if(!data)status.textContent='Загрузка из БМС…';
    try{
      const next=await api('/api/restreams',{query:range(),timeout:30000});
      if(request!==seq || !S.user || S.tab!=='restreams' || S.month!==month)return;
      if(saving || version!==revision || grid.querySelector('input'))return;
      if(!Array.isArray(next.rows))throw Error('Нет данных от сервера');
      if(JSON.stringify(data)!==JSON.stringify(next)){data=next;render();}
      status.textContent=next.rows.length+' услуг · '+new Date().toLocaleTimeString('ru-RU')+
        (next.missing.length?' · Не загружены: '+next.missing.join(', '):'')+
        (canEdit('restreams')?' · Голубой фон — автозаполнение, жёлтый — ручная правка. Очистите для сброса.':' · Просмотр без параметров потоков');
    }catch(e){if(request===seq)status.textContent='Не удалось обновить. '+e.message;}
  }
  setInterval(()=>{if(S.user && S.tab==='restreams' && !document.hidden && !saving && !grid.querySelector('input'))load()},60000);
  return {load,clear};
};

function restreamValue(auto,edits,col){
  if(col===3)return String(auto[3]||'').replace(/^(\d{4})-(\d{2})-(\d{2})$/,'$3.$2.$1');
  if(col===16 || col===63)return auto[col]||'';
  if(col!==5)return edits[col]||auto[col]||'';
  const start=edits[6]||auto[6]||'';
  const format=edits[4]||auto[4]||'';
  const delta=format==='встык'?0:/^(?:за )?(\d+)(?: мин)?$/.exec(format)?.[1];
  if(delta==null || !/^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(start))return edits[4]?'':auto[5]||'';
  const total=(Number(start.split(':')[0])*60+Number(start.split(':')[1])-Number(delta)+1440)%1440;
  return [Math.floor(total/60),total%60].map(n=>String(n).padStart(2,'0')).join(':');
}
