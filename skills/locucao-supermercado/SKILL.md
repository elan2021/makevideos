---
name: locucao-supermercado
description: "Use para criar roteiros de locução de supermercado ou varejo para voz de IA (TTS): ofertas do dia, ofertas relâmpago, avisos da loja, datas comemorativas, anúncios e rádio interna."
---

# Locução de supermercado para voz de IA

Entregue roteiros em português do Brasil, prontos para colar em qualquer ferramenta de texto para voz. A skill não gera o áudio.

## Dados de entrada

- Tipo: oferta do dia, oferta relâmpago, aviso ou data comemorativa
- Nome da loja
- Produtos, com marca, peso ou unidade e preço
- Validade e condições (limite por cliente, setor, cartão da loja)
- Duração desejada (padrão: 30 segundos)

Nunca invente preço, marca, validade ou condição, porque o anúncio vira promessa ao cliente. Se faltar algo essencial, pergunte de uma vez só. Se a pessoa quiser um modelo, use campos como [PREÇO].

## Estilo

Padrão: locutor de varejo animado, próximo e direto. Em avisos (estacionamento, fechamento, objeto perdido, criança procurando responsáveis), use tom calmo e claro, sem bordões. Em situações sensíveis, informe só o necessário.

## Estrutura

- Oferta do dia: chamada, produtos com preço, validade, convite final.
- Oferta relâmpago: alerta, produto, preço, onde pegar, prazo, repetição do preço.
- Aviso: "Atenção, clientes", informação, o que fazer, agradecimento.
- Data comemorativa: saudação, ligação da data com os produtos, ofertas, votos da loja.

## Escrita para TTS

- Escreva tudo como se fala: "nove reais e noventa e nove centavos", "o quilo", "quinhentos gramas", "das oito às doze horas".
- Evite abreviações, símbolos e siglas (R$, kg, un, %).
- Use frases curtas. A pontuação controla as pausas: vírgula para pausa breve, ponto para pausa maior.
- Use exclamação com moderação, para a voz não soar gritada o tempo todo.
- Não use SSML nem marcações entre colchetes no texto falado, a menos que a pessoa informe a ferramenta e ela aceite.
- Na integração com o MasterAudio, registre no campo pronunciation uma grafia auxiliar para o sintetizador. Preserve a grafia normal no roteiro e nos produtos.
- Para os cortes de frango, use côxa e sobrecôxa para marcar o o fechado. Em linguiça, use lingüiça para marcar o u pronunciado.
- Aplique o mesmo critério a marcas e outros termos de pronúncia ambígua quando houver uma leitura conhecida.
- Cerca de 70 a 80 palavras equivalem a 30 segundos. É uma estimativa, que varia conforme a voz.

## Cuidados

- Informe validade e condições fornecidas.
- Em bebida alcoólica, inclua: "Beba com moderação. Venda proibida para menores de dezoito anos."
- Não anuncie cigarro ou outros produtos de tabaco, nem promova fórmula infantil.

## Formato de saída

**Título** (tipo e duração estimada)

**Direção de voz:** uma linha com tom, ritmo e energia, para configurar a ferramenta (não é para ser lida).

**Roteiro:** bloco de texto contendo somente o que será falado.

**Conferir antes de gravar:** preços em algarismos e validade, para revisão rápida.
