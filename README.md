# Make Videos

Studio de vídeos de ofertas, geração de spots, editor de encartes e administração de temas e trilhas.

## Desenvolvimento local

1. Instale Python 3.12 e execute `python -m pip install -r requirements-local.txt`.
2. Copie `.env.example` para `.env` e preencha as variáveis do Turso e da Groq. Ajuste `REELFORGE_ROOT` para a pasta do ReelForge na sua máquina.
3. Inicie o Voz Studio na porta configurada em `QWEN_STUDIO_PORT`. Execute `python server.py` e abra `http://127.0.0.1:8000/studio`.

## Prévia privada na Vercel

O repositório inclui `vercel.json` e o ponto de entrada `api/index.py`. Importe o repositório do GitHub na Vercel com a raiz do Make Videos como **Root Directory**. Use o preset **Other** e deixe os comandos de build e a pasta de saída nos padrões. A função instala as dependências de `requirements.txt`.

Configure as variáveis no ambiente de Preview do projeto antes do primeiro deploy.

| Variável | Para que serve |
| --- | --- |
| `MASTERAUDIO_PREVIEW_PASSWORD` | Senha de acesso à tela de login do Make Videos. Use uma senha longa e exclusiva. |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | Acesso ao banco da prévia. Use um banco separado para testes. |
| `GROQ_API_KEY` | Geração de roteiros com IA no Studio e no Gerador de Spots. |
| `MASTERAUDIO_OTP_URL`, `MASTERAUDIO_OTP_TOKEN` | URL HTTPS do serviço Go no Railway e valor de `OTP_API_TOKEN`. Ativam o login por WhatsApp com números cadastrados. |
| `MASTERAUDIO_CREDIT_ADMIN_IDS` | IDs dos cadastros autorizados a conceder créditos, separados por vírgulas. Preencha para ativar a cobrança por geração. |
| `QWEN_STUDIO_URL`, `QWEN_STUDIO_TOKEN` | URL HTTPS do serviço de voz e seu token Bearer. Para Modal Proxy Auth, o token tem o formato `id.segredo`. |
| `MASTERAUDIO_WORKER_URL`, `MASTERAUDIO_WORKER_TOKEN` | URL HTTPS e token Bearer do serviço de mídia. Configure quando esse serviço estiver publicado. |

A tela de login da Vercel usa uma sessão de oito horas para proteger as páginas internas e as APIs. Com o serviço OTP configurado, o login usa o WhatsApp cadastrado, com validade de cinco minutos e verificação de uso único no Turso. A senha de prévia continua sendo usada como segredo de assinatura. Sem as variáveis do serviço OTP, a versão online oferece o formulário de senha da prévia. O OTP de teste é usado na instalação local.

## Créditos

Com o login por WhatsApp e `MASTERAUDIO_CREDIT_ADMIN_IDS` configurados, cada conta começa com saldo zero. Os administradores usam `/admin/creditos` para consultar o WhatsApp cadastrado e conceder créditos. Uma geração de vídeo ou spot reserva um crédito. Ao concluir, o crédito é consumido. Falhas informadas pelo serviço liberam a reserva. Reservas abandonadas expiram depois de duas horas. Prévias, roteiros, amostras de voz e encartes continuam gratuitos. A instalação local deixa os créditos desativados.

## Serviços remotos

- O Make Videos encaminha voz para um serviço Qwen compatível com `GET /api/voices`, `POST /api/encarteiro/speak` ou `POST /api/speak`, `GET /api/jobs/{id}` e as rotas de áudio usadas pelo Voz Studio.
- Na Vercel, as rotas de temas, categorias, trilhas, modelos de encarte enviados, busca de imagens, vídeo e clonagem antiga são encaminhadas ao serviço de mídia. Ele deve manter os mesmos caminhos HTTP do Make Videos, autenticar o token e persistir arquivos e o estado dos jobs. O entrypoint da Vercel responde com indisponibilidade quando essa conexão ainda não foi configurada.
- O render deve usar um job assíncrono no serviço de mídia. Envie ZIPs, WAVs e imagens grandes diretamente ao armazenamento e devolva URLs de download para os vídeos grandes. A API da Vercel encaminha apenas cargas de até 4,5 MB. O fluxo de upload direto e o armazenamento persistente dos temas instalados ainda precisam ser integrados antes da produção.

Os temas instalados, as trilhas enviadas, as vozes locais, os vídeos, os logs e o `.env` ficam fora do Git. Os arquivos de exemplo usados para ensinar a importação ficam em `static/`.

### Deploy no Modal

O app `makevideos-media` hospeda o catálogo em CPU e enfileira a renderização em uma função ReelForge separada. O app `makevideos-voice` usa CPU para listar vozes e consultar jobs e uma GPU L4 para sintetizar áudio. Os dois apps podem escalar para zero.

1. Autentique a CLI do Modal e crie o Secret `makevideos-media` com `MASTERAUDIO_WORKER_TOKEN` e o Secret `makevideos-voice` com `QWEN_STUDIO_TOKEN`. Use tokens independentes com pelo menos 32 caracteres.
2. Defina `REELFORGE_DEPLOY_SOURCE` e `QWEN_DEPLOY_SOURCE` se os códigos estiverem fora de `D:/reelforge` e `D:/Qwen3-TTS/app`. Execute `python -m modal deploy modal_media.py` e `python -m modal deploy modal_voice.py`.
3. Importe `theme_uploads` (incluindo `catalog.json`), `flyer_theme_uploads` e `soundtrack_uploads` nos diretórios correspondentes do volume `makevideos-media`. As pastas das vozes vão na raiz de `makevideos-voice-references`, com `meta.json`, `anchor.json` e `reference.wav` em cada pasta.
4. Configure na Vercel `MASTERAUDIO_WORKER_URL` e `QWEN_STUDIO_URL` com as URLs exibidas pelo deploy e os respectivos tokens. Faça um novo deploy.

Cada serviço oferece `GET /health` com token Bearer. Use `GET /api/themes` e `GET /api/voices` para conferir os catálogos após a importação. O download dos MP4s usa um link assinado de 15 minutos emitido pelo serviço de mídia. O limite de 4,5 MB da Vercel ainda se aplica aos uploads feitos pelo Studio.

Referências: [Configuração de projetos Vercel](https://vercel.com/docs/project-configuration) · [Variáveis de ambiente](https://vercel.com/docs/environment-variables) · [Uploads grandes](https://vercel.com/docs/errors/function_payload_too_large) · [Autenticação do Modal](https://modal.com/docs/guide/webhook-proxy-auth)

## Convites de vídeo com entrega por WhatsApp

Em `/admin/creditos`, consulte um WhatsApp cadastrado com saldo e escolha **Criar link de uso único**. Compartilhe o endereço completo, incluindo o trecho após `#`. Quem tiver o endereço poderá criar o vídeo sem entrar na conta e consultar o resultado. O destinatário é o WhatsApp consultado. A conta precisa ter saldo no momento da geração.

A geração reserva um crédito. O serviço de mídia confirma a cobrança ao concluir o MP4, mesmo se a aba for fechada. Erro de renderização libera a reserva. Falha de envio mantém o download no mesmo link e não libera uma segunda geração. Confira o estado do WhatsApp antes de distribuir os links.

### Publicação

1. Atualize o serviço Go no Railway com `video.go` e o Dockerfile atualizado. A rota `POST /v1/video/send` usa a autenticação do Make Videos e aceita MP4 de até 64 MiB.
2. No Modal, crie o segredo `makevideos-invites` com `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `MASTERAUDIO_OTP_URL` e `MASTERAUDIO_OTP_TOKEN` do mesmo ambiente da Vercel. Use a URL base HTTPS do serviço Go. Publique `modal_media.py` antes da interface.
3. Publique a aplicação na Vercel com `MASTERAUDIO_INVITE_ADMIN_IDS` para gerenciar créditos e convites sem ativar cobrança no Studio comum. Quem já está em `MASTERAUDIO_CREDIT_ADMIN_IDS` também tem acesso. O próprio serviço cria as tabelas dos convites. A rota `/convite` é da versão hospedada, atendida por `api/index.py`.

Os testes isolados usam `python -m unittest test_video_invites` e, no projeto Go, `go test ./...`. Nenhum desses testes envia mensagens reais.
