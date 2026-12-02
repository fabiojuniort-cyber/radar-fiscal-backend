# Roteiro — Limpeza do acervo antigo por tipo (grupo 3, maior volume primeiro)

Este roteiro aplica a **Opção A do Guia 2** (`NOVOS-TIPOS-LIMPEZA-PELA-TELA.md`) aos tipos do **grupo 3**, que têm o modo **"Excluir, salvo termo forte"** (`EXCLUDE_UNLESS_STRONG`). Os tipos vão um de cada vez, começando pelos que têm mais publicações guardadas.

**Regra fixa:** nada é apagado sem que **o Fábio veja a prévia daquele tipo e aprove**. Cada tipo exige uma prévia e uma aprovação. Não se usa "Reaplicar filtro ao acervo" (Opção B).

> ⚠️ Nunca cole senha, token ou cookie no chat, em issue ou em PR.

## 1. Montar a fila por volume (no computador do Fábio, só leitura)

A rotina do Guia 1 já gravou, para cada tipo salvo, quantas publicações guardadas aquele modo descartaria. Essa contagem é a coluna `publicacoes_ja_guardadas_que_este_modo_descartaria_...` de `$OUT\phase1-report.csv`. Para listar os 20 maiores do grupo 3, rode no PowerShell, com o mesmo `$OUT` do Guia 1:

```powershell
$rep = Get-Content "$OUT\phase1-report.csv" -Encoding UTF8 | ConvertFrom-Csv -Delimiter ';'
$col = ($rep[0].PSObject.Properties.Name | Where-Object { $_ -like 'publicacoes_ja_guardadas*' })
$rep | Where-Object { $_.modo -eq 'EXCLUDE_UNLESS_STRONG' -and $_.resultado -eq 'SAVED' } |
  Sort-Object { [int]$_.$col } -Descending |
  Select-Object -First 20 fonte, secao, tipo, @{n='na_previa_do_save';e={$_.$col}}, blockedCompany, blockedOtherSource |
  Format-Table -AutoSize
```

Esse comando só lê um arquivo local. Não acessa o site e não apaga nada.

- A contagem é a do momento em que a regra foi salva e pode ter mudado desde então. **O número que vale é o da prévia na tela** (passo 2.4).
- Tipos com `0` não têm o que apagar e não precisam entrar na fila.

**Ordem provisória,** caso o relatório não esteja à mão. Ela vem da coluna "ocorrências" da planilha e serve só como referência, porque não é a contagem do acervo:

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
4. Clique em **"Consultar prévia F3"** e **anote** na tabela da seção 3:
   - **N**, que aparece em "N publicações serão apagadas ao salvar";
   - as **protegidas**: empresa cliente e outra origem oficial;
   - **3 amostras** de título.
5. **Pare aqui e decida (Fábio):**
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
