# Roteiro — Limpeza do acervo antigo por tipo (grupo 3, maior volume primeiro)

Este roteiro aplica a **Opção A do Guia 2** (`NOVOS-TIPOS-LIMPEZA-PELA-TELA.md`) aos tipos do **grupo 3**, que têm o modo **"Excluir, salvo termo forte"** (`EXCLUDE_UNLESS_STRONG`). Os tipos vão um de cada vez, começando pelos que têm mais publicações guardadas.

**Regra fixa:** nada é apagado sem que **o Fábio veja a prévia daquele tipo e aprove**. Cada tipo exige uma prévia e uma aprovação. Não se usa "Reaplicar filtro ao acervo" (Opção B).

> ⚠️ Nunca cole senha, token ou cookie no chat, em issue ou em PR.

## 1. Levantar o lote, somente leitura (Fábio, no PowerShell)

Abra a janela como no Guia 1, seção 2: entre em `cd $HOME\radar-fiscal-backend` e defina `$BASE`, o e-mail e a senha oculta. Depois atualize o código e rode o levantamento. Passe os **dois** relatórios da `phase1`: o da planilha principal e o da complementar. Ajuste os caminhos se as pastas tiverem outro nome.

```powershell
git checkout main; git pull; npm ci
$SURVEY = "$HOME\filtro-coleta\limpeza-lote-1"
npx tsx ops/collection-filter/survey-cleanup.ts --base-url $BASE --report "$OUT\phase1-report.csv" --report "$OUT_COMPLEMENTAR\phase1-report.csv" --out $SURVEY --top 10 --candidates 20
```

O que o levantamento faz:
1. **Ordena os tipos do grupo 3** ("Excluir, salvo termo forte") pela contagem registrada quando cada regra foi salva. Para isso só lê os arquivos locais.
2. **Consulta a prévia ao vivo dos 20 maiores**, duas vezes por tipo, para separar o que seria apagado do que fica por termo forte. A prévia **só lê** e não grava, não confirma e não apaga nada. Cada consulta percorre o acervo da fonte e pode levar alguns segundos.
3. **Reordena pela contagem ao vivo** e propõe os **10 maiores** em `$SURVEY\lote-proposto.md`. Para cada tipo, o arquivo traz:
   - quantas seriam apagadas;
   - quantas ficam protegidas (empresa cliente / outra origem oficial);
   - quantas ficam por termo forte;
   - 3 títulos de exemplo.

Os arquivos gerados são estes:

| Arquivo | Conteúdo |
|---|---|
| `lote-proposto.md` | O lote para aprovação. Mande este arquivo para a COORD, **sem senha**. |
| `previas-ao-vivo.csv` | Os 20 tipos consultados, com todos os números. |
| `grupo3-ordenado-pelo-save.csv` | Todos os tipos do grupo 3, pela contagem do save. |

**Ordem provisória,** só para referência, caso o levantamento ainda não tenha rodado. Ela vem da coluna "ocorrências" da planilha e serve só como referência, porque não é a contagem do acervo:

| # | Fonte | Seção | Tipo | Ocorrências na planilha |
|---:|---|---|---|---:|
| 1 | dou | DO3 | Extratos de Contratos | 44 |
| 2 | doe-sp | ATOS NORMATIVOS | Registro Cadastral Ligado | 42 |
| 3 | dou | DO3 | Avisos de Licitação | 37 |
| 4 | dou | DO3 | Extratos de Termos Aditivos | 28 |
| 5 | doe-sp | ATOS NORMATIVOS | Abertura de Vistas e Manifestações | 23 |
| 6 | doe-sp | ATOS NORMATIVOS | Publicação de Danos ao Patrimônio | 23 |
| 7 | doe-sp | ATOS NORMATIVOS | Spi Ssgc | 21 |
| 8 | doe-sp | ATOS NORMATIVOS | Ata | 18 |
| 9 | doe-sp | ATOS NORMATIVOS | Autorização de Eventos Dppc | 14 |
| 10 | doe-sp | ATOS NORMATIVOS | Ementas Conflitos de Atribuição | 11 |

## 2. Para cada tipo da fila (pela tela)

1. Entre como administrador em **Administração → Filtro de Coleta** (`/admin/filtro-coleta`), aba **Tipos**.
2. Filtre a coluna **Nome do ato** pelo tipo e confira a **Fonte** e a **Seção**. O modo deve estar em **"Excluir, salvo termo forte"**.
3. Para abrir a prévia, mude o **Modo** para **"Manter sempre"**. Isso salva e não apaga nada. Depois mude de volta para **"Excluir, salvo termo forte"**, e abre a janela **"Classificar Nome do ato"**.
4. Clique em **"Consultar prévia F3"** e confira se o número bate com o `lote-proposto.md`. Se a diferença for grande, anote e mande para a COORD antes de seguir. Anote na tabela da seção 3:
   - **N**, que aparece em "N publicações serão apagadas ao salvar";
   - as **protegidas**: empresa cliente e outra origem oficial;
   - **3 amostras** de título.
5. **O lote só segue depois de aprovado pelo Fábio** com base no `lote-proposto.md`. Na tela, para cada tipo:
   - se alguma amostra for tributária ou houver dúvida, clique em **Cancelar**. Nada é apagado. Anote "não aprovado" e o motivo, e mande para a COORD;
   - se aprovar, siga para o passo 6.
6. Clique em **"Salvar e excluir N publicações"**. A exclusão anda em lotes de até 500, e **"Parar após o lote atual"** interrompe com segurança.
7. Se aparecer **"A prévia mudou. Consulte e confirme novamente."**, volte ao passo 4. A contagem nova precisa ser vista e aprovada de novo.
8. Anote o resultado (apagadas / paradas) e vá para o próximo tipo.

**Ritmo sugerido:** os 10 primeiros tipos no primeiro dia. Ao final, mande a tabela para a COORD antes de continuar com o restante.

## 3. Registro (copie para uma planilha)

| Data/hora | Fonte | Seção | Tipo | N na prévia | Protegidas (empresa / outra origem) | Amostras conferidas | Aprovado pelo Fábio? | Resultado |
|---|---|---|---|---:|---|---|---|---|
| | | | | | | | sim / não (motivo) | apagadas X / parado / cancelado |

## 4. O que este roteiro não faz

- Não apaga nada dos grupos 1 e 2 (**"Manter sempre"** e **"Manter só se tiver termo tributário"**).
- Não usa **"Reaplicar filtro ao acervo"**.
- Não roda script contra o site. A fila é montada a partir de um arquivo local, e toda exclusão é feita pela tela, com prévia.
- Publicações vinculadas a empresa cliente ou com outra origem oficial continuam protegidas.
