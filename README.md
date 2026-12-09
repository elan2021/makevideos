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
| `QWEN_STUDIO_URL`, `QWEN_STUDIO_TOKEN` | URL HTTPS do serviço de voz e seu token Bearer. Para Modal Proxy Auth, o token tem o formato `id.segredo`. |
| `MASTERAUDIO_WORKER_URL`, `MASTERAUDIO_WORKER_TOKEN` | URL HTTPS e token Bearer do serviço de mídia. Configure quando esse serviço estiver publicado. |

A tela de login da Vercel usa uma sessão de oito horas para proteger as páginas internas e as APIs. Com o serviço OTP configurado, o login usa o WhatsApp cadastrado, com validade de cinco minutos e verificação de uso único no Turso. A senha de prévia continua sendo usada como segredo de assinatura. Sem as variáveis do serviço OTP, a versão online oferece o formulário de senha da prévia. O OTP de teste é usado na instalação local.

## Serviços remotos

- O Make Videos encaminha voz para um serviço Qwen compatível com `GET /api/voices`, `POST /api/encarteiro/speak` ou `POST /api/speak`, `GET /api/jobs/{id}` e as rotas de áudio usadas pelo Voz Studio.
- Na Vercel, as rotas de temas, categorias, trilhas, modelos de encarte enviados, busca de imagens, vídeo e clonagem antiga são encaminhadas ao serviço de mídia. Ele deve manter os mesmos caminhos HTTP do Make Videos, autenticar o token e persistir arquivos e o estado dos jobs. O entrypoint da Vercel responde com indisponibilidade quando essa conexão ainda não foi configurada.
- O render deve usar um job assíncrono no serviço de mídia. Envie ZIPs, WAVs e imagens grandes diretamente ao armazenamento e devolva URLs de download para os vídeos grandes. A API da Vercel encaminha apenas cargas de até 4,5 MB. O fluxo de upload direto e o armazenamento persistente dos temas instalados ainda precisam ser integrados antes da produção.

Os temas instalados, as trilhas enviadas, as vozes locais, os vídeos, os logs e o `.env` ficam fora do Git. Os arquivos de exemplo usados para ensinar a importação ficam em `static/`.

Referências: [Configuração de projetos Vercel](https://vercel.com/docs/project-configuration) · [Variáveis de ambiente](https://vercel.com/docs/environment-variables) · [Uploads grandes](https://vercel.com/docs/errors/function_payload_too_large) · [Autenticação do Modal](https://modal.com/docs/guide/webhook-proxy-auth)
