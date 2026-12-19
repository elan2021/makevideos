(() => {
  'use strict';
  const base = '/api/admin/leads';
  const $ = id => document.getElementById(id);
  let leads = [], active = null, ready = false, example = null, filter = 'all', busy = false, loading = false, historyBusy = false, lastSignature = '', messageTimer;
  const drafts = new Map();
  const initials = name => name.split(/\s+/).filter(Boolean).slice(0,2).map(p=>p[0].toUpperCase()).join('');
  const phoneLabel = phone => phone.length === 13 ? `+${phone.slice(0,2)} (${phone.slice(2,4)}) ${phone.slice(4,9)}-${phone.slice(9)}` : `+${phone}`;
  const timeLabel = ts => ts ? new Date(ts*1000).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'}) : '';
  const feedback = (text='', error=false) => { $('feedback').textContent=text; $('feedback').classList.toggle('error',error); };
  async function api(path='', options={}) {
    const res=await fetch(base+path,{cache:'no-store',...options});
    let value; try { value=await res.json(); } catch { throw Error('O serviço não respondeu corretamente.'); }
    if(!res.ok)throw Error(value.error || 'Não foi possível concluir a operação.');
    return value;
  }
  const post = (path,body)=>api(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  function controls(){
    $('gift').disabled=!active||busy;
    $('send').disabled=!active||busy||!ready||!$('messageText').value.trim();
    $('sendExample').disabled=!active||busy||!ready||!example;
    $('messageText').disabled=!active||busy;
    $('exampleName').textContent=example?`Exemplo · ${example.name}`:'Nenhum vídeo de exemplo cadastrado';
  }
  function renderList(){
    const q=$('search').value.toLocaleLowerCase().trim();
    const list=leads.filter(x=>(filter==='all'||x.ts)&&(!q||[x.name,x.handle,x.phone].some(v=>String(v??'').toLocaleLowerCase().includes(q)))).sort((a,b)=>(b.ts||0)-(a.ts||0)||a.name.localeCompare(b.name,'pt-BR'));
    $('count').textContent=`${list.length}/${leads.length}`;
    const container=$('leadList');container.replaceChildren();
    for(const lead of list){
      const button=document.createElement('button');button.type='button';button.className='lead'+(active?.phone===lead.phone?' active':'');button.setAttribute('aria-pressed',String(active?.phone===lead.phone));
      const avatar=document.createElement('span');avatar.className='avatar';avatar.textContent=initials(lead.name);
      const details=document.createElement('span');details.className='lead-info';const name=document.createElement('strong');name.textContent=lead.name;const info=document.createElement('small');info.textContent=lead.text||phoneLabel(lead.phone);details.append(name,info);
      const time=document.createElement('span');time.className='lead-time';time.textContent=timeLabel(lead.ts);button.append(avatar,details,time);button.onclick=()=>selectLead(lead);container.append(button);
    }
    $('listStatus').textContent=list.length?'':leads.length?'Nenhum lead encontrado.':'Nenhum lead cadastrado.';
  }
  async function refreshList(){
    if(loading)return;loading=true;
    try{const data=await api();leads=data.leads||[];ready=!!data.ready;$('connection').className=`connection ${ready?'online':'offline'}`;$('connection').innerHTML='<span></span>'; $('connection').append(ready?'WhatsApp conectado':'WhatsApp indisponível');renderList();}
    catch(e){ready=false;$('connection').className='connection offline';$('connection').textContent='Falha de conexão';$('listStatus').textContent=e.message;}finally{loading=false;controls();}
  }
  function emptyMessage(text){const p=document.createElement('p');p.className='empty-chat';p.textContent=text;$('messages').replaceChildren(p);}
  async function selectLead(lead){
    if(busy)return;if(active)drafts.set(active.phone,$('messageText').value);
    active=lead;lastSignature='';$('inbox').classList.add('open');$('welcome').hidden=true;$('chat').hidden=false;$('chatAvatar').textContent=initials(lead.name);$('chatName').textContent=lead.name;$('chatPhone').textContent=phoneLabel(lead.phone);$('profile').href=lead.profile||`https://www.instagram.com/${encodeURIComponent(lead.handle)}/`;$('messageText').value=drafts.get(lead.phone)||'';feedback();emptyMessage('Carregando conversa…');renderList();controls();await refreshMessages(true);}
  async function refreshMessages(force=false){
    if(!active||!ready||(!force&&historyBusy))return;const phone=active.phone;historyBusy=true;
    try{const rows=await api('/messages?phone='+encodeURIComponent('+'+phone));if(active?.phone!==phone)return;const signature=JSON.stringify(rows);if(signature===lastSignature&&!force)return;lastSignature=signature;
      if(!rows.length){emptyMessage('Nenhuma mensagem registrada ainda. Envie uma mensagem para iniciar.');return;}
      const area=$('messages'),nearBottom=area.scrollHeight-area.scrollTop-area.clientHeight<90;area.replaceChildren();
      for(const row of rows){const div=document.createElement('div');div.className='message'+(row.mine?' mine':'');if(row.kind!=='text'){const media=document.createElement('span');media.className='media-type';media.textContent={video:'▶ Vídeo',audio:'♫ Áudio',image:'▧ Foto',document:'▤ Documento'}[row.kind]||'Anexo';div.append(media);}div.append(document.createTextNode(row.text));const stamp=document.createElement('small');stamp.textContent=new Date(row.ts*1000).toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'})+(row.mine?' · Enviada':'');div.append(stamp);area.append(div);}
      if(nearBottom||force)area.scrollTop=area.scrollHeight;
    }catch(e){if(active?.phone===phone&&force)emptyMessage(e.message);}finally{historyBusy=false;}
  }
  async function loadExample(){try{const data=await api('/example');example=data.example; $('currentExample').textContent=example?`${example.name} · ${(example.size/1048576).toFixed(1)} MB`:'Nenhum vídeo cadastrado.';}catch(e){$('currentExample').textContent=e.message;}finally{controls();}}
  $('search').oninput=renderList;$('reload').onclick=refreshList;
  document.querySelectorAll('.filter').forEach(b=>b.onclick=()=>{filter=b.dataset.filter;document.querySelectorAll('.filter').forEach(x=>x.classList.toggle('selected',x===b));renderList();});
  $('mobileBack').onclick=()=>{$('inbox').classList.remove('open');};$('messageText').oninput=controls;
  $('gift').onclick=async()=>{if(!active||busy)return;const phone=active.phone;busy=true;controls();feedback('Gerando o link de brinde…');try{const {url}=await post('/gift',{phone:'+'+phone});if(active?.phone!==phone)return;const input=$('messageText');if(!input.value.includes(url))input.value=(input.value.trim()?input.value.trim()+'\n':'')+url;drafts.set(phone,input.value);feedback('Link de brinde adicionado à mensagem.');}catch(e){feedback(e.message,true);}finally{busy=false;controls();$('messageText').focus();}};
  $('messageForm').onsubmit=async e=>{e.preventDefault();if(!active||busy||!ready)return;const phone=active.phone,text=$('messageText').value.trim();if(!text)return;busy=true;controls();feedback('Enviando mensagem…');try{await post('/send',{phone:'+'+phone,text});if(active?.phone===phone){$('messageText').value='';drafts.delete(phone);feedback('Mensagem enviada.');await refreshMessages(true);await refreshList();}}catch(e){feedback(e.message,true);}finally{busy=false;controls();}};
  $('messageText').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('messageForm').requestSubmit();}});
  $('sendExample').onclick=async()=>{if(!active||busy||!example||!ready)return;const phone=active.phone;busy=true;controls();feedback('Enviando o vídeo de exemplo…');try{await post('/example/send',{phone:'+'+phone});feedback('Vídeo enviado.');await refreshMessages(true);await refreshList();}catch(e){feedback(e.message,true);}finally{busy=false;controls();}};
  $('exampleSettings').onclick=()=>{$('exampleDialog').showModal();loadExample();};$('closeExample').onclick=()=>{$('exampleDialog').close();};
  $('exampleForm').onsubmit=async e=>{e.preventDefault();const file=$('exampleFile').files[0];if(!file||!file.name.toLowerCase().endsWith('.mp4')||file.size>64*1024*1024||!file.size){$('uploadStatus').textContent='Selecione um MP4 de até 64 MB.';return;}const button=e.currentTarget.querySelector('[type=submit]');button.disabled=true;$('closeExample').disabled=true;const upload=crypto.randomUUID().replace(/-/g,''),size=2*1024*1024,parts=Math.ceil(file.size/size);try{for(let i=0;i<parts;i++){await api(`/example/parts/${upload}/${i}`,{method:'PUT',headers:{'Content-Type':'application/octet-stream'},body:file.slice(i*size,(i+1)*size)});$('uploadStatus').textContent=`Enviando ${Math.round((i+1)*100/parts)}%`;}await post('/example',{upload,parts,name:file.name});$('uploadStatus').textContent='Vídeo de exemplo cadastrado.';$('exampleFile').value='';await loadExample();}catch(err){$('uploadStatus').textContent=err.message;}finally{button.disabled=false;$('closeExample').disabled=false;}};
  refreshList().then(()=>loadExample());setInterval(refreshList,25000);messageTimer=setInterval(()=>refreshMessages(),4000);
})();
