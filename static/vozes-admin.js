const list = document.getElementById("adminVoiceList");
const notice = document.getElementById("voiceAdminMessage");
const refresh = document.getElementById("refreshVoiceCatalog");

function announce(text, error=false) {
  notice.textContent = text;
  notice.className = "feedback " + (error ? "error" : "success");
  notice.hidden = !text;
}

function voiceCard(voice) {
  const card = document.createElement("li");
  card.style.cssText="display:grid;gap:12px;padding:16px;border:1px solid #dce2dc;border-radius:12px;margin-bottom:10px";
  const title = document.createElement("strong");
  title.textContent = voice.name;
  const form = document.createElement("form");
  form.style.cssText="display:flex;align-items:end;gap:12px;flex-wrap:wrap";
  function field(label, input) {
    const wrapper = document.createElement("label");
    wrapper.className="field-group";
    wrapper.append(label,input);form.append(wrapper);
  }
  const name=document.createElement("input");
  name.value=voice.name;name.required=true;name.maxLength=100;
  field("Nome da voz",name);
  const tag=document.createElement("select");
  tag.append(new Option("Sem categoria",""), new Option("Varejo","varejo"),new Option("Impacto","impacto"));
  tag.value=voice.tag||"";
  field("Categoria",tag);
  const enabled=document.createElement("select");
  enabled.append(new Option("Disponível","yes"),new Option("Oculta","no"));
  enabled.value=voice.enabled?"yes":"no";
  field("Disponibilidade",enabled);
  const save=document.createElement("button");
  save.type="submit";save.className="inline-btn";save.textContent="Salvar";
  form.append(save);
  if(voice.audioUrl){
    const audio=document.createElement("audio");
    audio.controls=true;audio.preload="none";audio.src=voice.audioUrl;
    audio.style.maxWidth="100%";card.append(title,audio);
  } else card.append(title);
  card.append(form);
  form.addEventListener("submit",async event=>{
    event.preventDefault();
    save.disabled=true;
    try{
      const response=await fetch("/api/admin/vozes/"+encodeURIComponent(voice.id),{
        method:"PUT",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({name:name.value.trim(),tag:tag.value,enabled:enabled.value==="yes"})
      });
      const result=await response.json();
      if(!response.ok)throw Error(result.error||"Falha ao salvar a voz.");
      title.textContent=name.value.trim();
      announce("Alterações salvas.");
    }catch(error){announce(error.message,true)}
    finally{save.disabled=false}
  });
  return card;
}

async function loadVoices() {
  refresh.disabled=true;
  announce("Carregando vozes…");
  try {
    const response=await fetch("/api/admin/vozes",{cache:"no-store"});
    const data=await response.json();
    if(!response.ok)throw Error(data.error||"Não foi possível carregar as vozes.");
    list.replaceChildren(...data.map(voiceCard));
    announce(data.length?data.length+" vozes cadastradas.":"Nenhuma voz cadastrada.");
  }catch(error){announce(error.message,true)}
  finally{refresh.disabled=false}
}
refresh.addEventListener("click",loadVoices);
void loadVoices();
