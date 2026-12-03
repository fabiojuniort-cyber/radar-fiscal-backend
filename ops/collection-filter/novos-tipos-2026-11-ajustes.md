# Ajustes na planilha de Novos tipos

Decisão do COORD pela regra do Fábio: **na dúvida, KEEP_IF_TAX_TERM**. Os tipos abaixo foram para o grupo 2 (`KEEP_IF_TAX_TERM`, `2-generico`).

- Planilha recebida (commit `1d674f8a`): 21 / 19 / 576 (KEEP_ALWAYS / KEEP_IF_TAX_TERM / EXCLUDE_UNLESS_STRONG).
- Depois do ajuste: 19 / 52 / 545. São 33 tipos alterados, e o total continua em 616.
- **02/12/2026:** a linha 6 ("658/2026") foi **retirada** da planilha por decisão da COORD. É um resto de extração, e o servidor recusa regra com esse nome (`invalid_direct_rule_name`). A planilha oficial fica com 615 linhas: 19 / 51 / 545.

| # | Fonte | Seção | Tipo | Ocorrências | Antes | Depois | Motivo |
|---:|---|---|---|---:|---|---|---|
| 1 | doe-sp | ATOS NORMATIVOS | 156/2026pand | 1 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | resto de extração (COORD) |
| 2 | doe-sp | ATOS NORMATIVOS | 16 de Novembro de | 1 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | resto de extração (COORD) |
| 3 | doe-sp | ATOS NORMATIVOS | 18 de Maio de | 1 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | resto de extração (COORD) |
| 4 | doe-sp | ATOS NORMATIVOS | 38ª Sessão Ordinária | 1 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | resto de extração (COORD) |
| 5 | doe-sp | ATOS NORMATIVOS | 39ª Sessão Ordinária | 1 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | resto de extração (COORD) |
| 6 | doe-sp | ATOS NORMATIVOS | 658/2026 | 5 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | resto de extração (COORD) |
| 7 | doe-sp | ATOS NORMATIVOS | 9 de Novembro de | 4 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | resto de extração (COORD) |
| 8 | doe-sp | ATOS NORMATIVOS | Ata da 374ª | 1 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | resto de extração (identificado pelo EXEC) |
| 9 | doe-sp | ATOS NORMATIVOS | Ato de Nulidade | 1 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | tipo duvidoso (COORD) |
| 10 | doe-sp | ATOS NORMATIVOS | Auto de Infração | 1 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | tipo duvidoso (COORD) |
| 11 | doe-sp | ATOS NORMATIVOS | Auto de Infração e Imposição de Penalidade de Multa | 2 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | tipo duvidoso (COORD) |
| 12 | doe-sp | ATOS NORMATIVOS | Autos de Infração Para Imposição de Penalidades | 2 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | tipo duvidoso (COORD) |
| 13 | doe-sp | ATOS NORMATIVOS | Aviso | 13 | KEEP_ALWAYS | KEEP_IF_TAX_TERM | tipo duvidoso (COORD) |
| 14 | doe-sp | ATOS NORMATIVOS | Decisão Nº Junta Técnica de Primeira Instância Parecer Técnico da Junta Técnica de Primeira Instância | 43 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | tipo duvidoso (COORD) |
| 15 | doe-sp | ATOS NORMATIVOS | Decisão Nº Junta Técnica de Última Instância Parecer Técnico | 4 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | tipo duvidoso (COORD) |
| 16 | doe-sp | ATOS NORMATIVOS | Decisão de Recurso Administrativo | 2 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | tipo duvidoso (REV, condição do APTO) |
| 17 | doe-sp | ATOS NORMATIVOS | Deliberação Arsesp | 2 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | tipo duvidoso (COORD) |
| 18 | doe-sp | ATOS NORMATIVOS | Despacho do Governador | 2 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | tipo duvidoso (COORD) |
| 19 | doe-sp | ATOS NORMATIVOS | Extrato 37ª Sessão Ordinária | 1 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | resto de extração (identificado pelo EXEC) |
| 20 | doe-sp | ATOS NORMATIVOS | Instrução Normativa Nº Intimação | 2 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | tipo duvidoso (COORD) |
| 21 | doe-sp | ATOS NORMATIVOS | Instrução Normativa Nº Intimação 75/19/26 | 1 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | tipo duvidoso (COORD) |
| 22 | doe-sp | ATOS NORMATIVOS | Notificação | 3 | KEEP_ALWAYS | KEEP_IF_TAX_TERM | tipo duvidoso (COORD) |
| 23 | doe-sp | ATOS NORMATIVOS | Pauta da 38ª Sessão Ordinária | 1 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | resto de extração (identificado pelo EXEC) |
| 24 | doe-sp | ATOS NORMATIVOS | Publicação Pd's Outubro de | 1 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | resto de extração (identificado pelo EXEC) |
| 25 | doe-sp | ATOS NORMATIVOS | Publicação Silvio Renato F. de Almeida Cpf 01x.xxx.xxx 08 | 1 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | resto de extração (identificado pelo EXEC) |
| 26 | doe-sp | ATOS NORMATIVOS | Publicação de Autos de Infração e Imposição da Penalidade de Multa | 1 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | tipo duvidoso (COORD) |
| 27 | doe-sp | ATOS NORMATIVOS | Publicação de Comunicado | 8 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | tipo duvidoso (COORD) |
| 28 | doe-sp | ATOS NORMATIVOS | Publicação dos Autos de Infração e Imposição da Penalidade de Multa | 2 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | tipo duvidoso (COORD) |
| 29 | doe-sp | ATOS NORMATIVOS | Resolução Pge | 2 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | tipo duvidoso (COORD) |
| 30 | doe-sp | ATOS NORMATIVOS | Tabela de Preços Unitários do | 1 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | resto de extração (identificado pelo EXEC) |
| 31 | dou | DO1 | Despachos do Presidente da República | 1 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | tipo duvidoso (COORD) |
| 32 | dou | DO1 | Pautas de Julgamentos | 3 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | tipo duvidoso (REV, condição do APTO) |
| 33 | dou | DO1 | Sessão Ordinária de Julgamento | 1 | EXCLUDE_UNLESS_STRONG | KEEP_IF_TAX_TERM | resto de extração (identificado pelo EXEC) |

## Dado pessoal em nome de tipo (P3 da REV)

A linha `Publicação Silvio Renato F. de Almeida Cpf 01x.xxx.xxx 08` (doe-sp, ATOS NORMATIVOS) é um resto de extração. O título da publicação traz o nome de uma pessoa e um CPF parcialmente mascarado.

Esse "nome" **foi mantido** na planilha. Trocá-lo por um rótulo neutro não teria o mesmo efeito, por dois motivos:
- **No servidor:** a regra do Filtro de Coleta é identificada pelo Nome do ato extraído do título (fonte + seção + nome normalizado). Um rótulo neutro criaria uma regra que nunca casa com essa publicação.
- **Na rotina:** ela também casa cada linha da planilha com o item vivo por esse mesmo nome. A linha viraria "sem item vivo" e não seria aplicada.

O mesmo texto já está no título da publicação oficial guardada no acervo e no inventário de Novos tipos do servidor. A planilha não acrescenta um dado novo.

**Recomendação, fora deste PR:** a frente de coleta (F2) poderia mascarar nomes pessoais e CPF na extração do Nome do ato, para que restos de extração assim não virem nomes de regra.
