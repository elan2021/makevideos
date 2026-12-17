(() => {
  const steps = [
  [
    "Ofertas",
    "Comece pelo nome da loja. Depois, escreva o nome, o preço e a unidade de cada produto. Você pode colocar uma oferta por linha. Quando terminar, toque em Revisar ofertas.",
    "Arroz 5 kg por R$ 24,90\nFeijão 1 kg por R$ 8,99",
    "#input"
  ],
  [
    "Fotos e locução",
    "Busque as fotos dos produtos e revise o roteiro. Escolha o locutor e toque em Gravar trechos. Ouça a narração, escolha uma trilha se quiser e toque em Gerar spot para preparar o áudio do vídeo.",
    "Buscar fotos → Escolher locutor → Gravar trechos",
    "#find-images,#voice"
  ],
  [
    "Tema e prévia",
    "Toque em Escolher tema. Na prévia, você pode conferir a animação e ajustar a posição dos elementos em cada oferta. Quando estiver do seu jeito, toque em Confirmar prévia.",
    "Escolher tema → Editar prévia → Confirmar prévia",
    "#theme"
  ],
  [
    "Gerar e receber",
    "Toque em Gerar MP4 para usar seu brinde. Quando o vídeo ficar pronto, o Make Videos envia o arquivo para o WhatsApp vinculado ao convite. Você também pode assistir e baixar o vídeo nesta página.",
    "Gerar MP4 → Receber pelo WhatsApp",
    "#generate"
  ]
];
  const dialog = document.querySelector('#gift-tour');
  const launch = document.querySelector('#show-gift-tour');
  const title = document.querySelector('#gift-tour-title');
  const detail = document.querySelector('#gift-tour-detail');
  const sample = document.querySelector('#gift-tour-example');
  const count = document.querySelector('#gift-tour-count');
  const player = document.querySelector('#gift-tour-audio');
  const previous = document.querySelector('#gift-tour-back');
  const next = document.querySelector('#gift-tour-next');
  const go = document.querySelector('#gift-tour-go');
  let index = 0;

  function render() {
    const [heading, instruction, example] = steps[index];
    player.pause();
    player.src = '/convite-guia-' + (index + 1) + '.mp3';
    title.textContent = heading;
    detail.textContent = instruction;
    sample.textContent = example;
    count.textContent = 'Etapa ' + (index + 1) + ' de ' + steps.length;
    previous.disabled = index === 0;
    next.textContent = index === steps.length - 1 ? 'Concluir' : 'Próxima etapa';
    go.hidden = !findTarget();
  }

  function findTarget() {
    return [...document.querySelectorAll(steps[index][3])].find(
      control => !control.disabled && control.getClientRects().length > 0,
    );
  }

  launch.addEventListener('click', () => {
    if (dialog.open) return;
    render();
    dialog.showModal();
  });
  previous.addEventListener('click', () => {
    if (!index) return;
    index--;
    render();
    title.focus();
  });
  next.addEventListener('click', () => {
    if (index === steps.length - 1) {
      dialog.close();
      index = 0;
      return;
    }
    index++;
    render();
    title.focus();
  });
  go.addEventListener('click', () => {
    const target = findTarget();
    dialog.close();
    if (target) {
      target.focus({preventScroll:true});
      target.scrollIntoView({block:'nearest'});
    }
  });
  dialog.addEventListener('close', () => player.pause());
})();
