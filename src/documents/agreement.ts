/**
 * The tenancy agreement (A4). Rendered from the frozen AgreementTerms, so the
 * draft preview and the signed original come out of the same template.
 */
import QRCode from 'qrcode'
import { EarlyTermination, IdType, RenewalOption } from '../../generated/prisma'
import { maskIdNumber } from '../schemas/terms.schema'
import { amountInWords } from '../util/amount-in-words'
import {
  AgreementParty,
  AgreementTerms,
  partyName,
} from '../util/agreement-terms'
import envConfig from '../configs/environment'
import {
  ID_TYPE,
  PERIOD_NOUN,
  formatDate,
  formatDateTime,
  formatMoney,
  formatMoneyShort,
  formatShortDate,
  initials,
} from './format'
import { SafeHtml, html, raw } from './html'
import { Logo, footer, letterhead, page } from './layout'
import { RenderJob } from './renderer'
import { themeFor } from './theme'

/** One party's e-signature, as recorded */
export type SignatureForPdf = {
  party: 'LANDLORD' | 'TENANT'
  typedName: string
  signedAt: Date
  otpSentTo: string
  ipAddress: string | null
  signerAddress: string | null
  signerIdType: IdType | null
  signerIdNumber: string | null
  witnessName: string | null
  witnessAddress: string | null
  witnessPhone: string | null
}

export type AgreementSigning = {
  version: number
  verificationCode: string
  signatures: SignatureForPdf[]
}

export type AgreementOptions = {
  /** Not yet agreed: watermark it and leave the signature lines blank */
  draft?: boolean
  /** Live copies only: a signed original records what was agreed, not what happened after */
  terminatedAt?: Date | null
  logo?: Logo | null
  now?: Date
}

export const verifyUrl = (code: string) =>
  `${envConfig.publicApiUrl}/api/v1/verify/${code}`

/** "41.66.12.7" -> "41.66.x.x": enough to show where from, not who */
const maskIp = (ip: string | null) => {
  if (!ip) return null
  const v4 = ip.replace(/^::ffff:/, '').split('.')
  return v4.length === 4
    ? `${v4[0]}.${v4[1]}.x.x`
    : `${ip.split(':').slice(0, 3).join(':')}:…`
}

/** Whole months between two dates, for the summary box ("12 months") */
function termLength(start: Date, end: Date) {
  const days = Math.round((end.getTime() - start.getTime()) / 86_400_000)
  const months = Math.round(days / 30.44)
  if (months >= 1) return `${months} month${months === 1 ? '' : 's'}`
  return `${days} day${days === 1 ? '' : 's'}`
}

const CSS = `
@page{size:A4}
.bar{height:5pt;background:var(--accent);margin-bottom:1.5pt}
.bar2{height:1.2pt;background:var(--gold);margin-bottom:18pt}
.ref{text-align:right;font-size:7.5pt;color:var(--muted);line-height:1.6}
.ref strong{color:var(--ink)}
.badge{display:inline-block;padding:2pt 7pt;border-radius:4pt;background:var(--warn-bg);color:var(--warn);font-weight:700;letter-spacing:.08em;font-size:7pt}
.eyebrow{font-size:7.5pt;font-weight:700;letter-spacing:.2em;color:var(--accent);margin-top:26pt}
h1{font-family:'Source Serif 4',Georgia,serif;font-size:30pt;font-weight:700;letter-spacing:-.015em;line-height:1.05;margin-top:4pt}
.where{font-family:'Source Serif 4',Georgia,serif;font-style:italic;font-size:11pt;color:#4A5A52;margin-top:6pt}
.terms{margin-top:18pt;border:1pt solid var(--line);border-radius:7pt;overflow:hidden}
.terms .top{display:grid;grid-template-columns:repeat(4,1fr);background:var(--tint)}
.terms .top>div{padding:11pt 13pt;border-right:1pt solid var(--line)}
.terms .top>div:last-child{border-right:none}
.terms .big{font-family:'Space Grotesk',sans-serif;font-size:15pt;font-weight:600;color:var(--dark);margin-top:3pt;white-space:nowrap}
.terms .bottom{display:grid;grid-template-columns:repeat(3,1fr);border-top:1pt solid var(--line);font-size:8.5pt}
.terms .bottom>div{padding:8pt 13pt;border-right:1pt solid var(--line)}
.terms .bottom>div:last-child{border-right:none}
.parties{display:grid;grid-template-columns:1fr 1fr;gap:16pt;margin-top:18pt}
.party{padding:1pt 0 1pt 12pt;border-left:2.5pt solid var(--accent)}
.party.tenant{border-left-color:var(--gold)}
.party .who{font-family:'Source Serif 4',Georgia,serif;font-size:13pt;font-weight:700;margin-top:4pt}
.party .lines{font-family:'Source Serif 4',Georgia,serif;font-size:9pt;line-height:1.55;color:#4A5A52;margin-top:2pt}
.party .role{color:var(--accent)}
.party.tenant .role{color:#8A6420}
.clauses{margin-top:18pt;columns:2;column-gap:22pt;font-family:'Source Serif 4',Georgia,serif;font-size:9pt;line-height:1.6;text-align:justify;hyphens:auto}
.clauses p{margin:0 0 6pt}
.clauses h2{font-size:9.5pt;font-weight:700;color:var(--accent);margin:0 0 3pt;break-after:avoid}
.clause{break-inside:avoid-column}
.clauses ol{margin:0 0 6pt;padding-left:14pt}
.clauses li{margin-bottom:2pt}
.flag{background:var(--warn-bg);padding:0 2pt}
.sigs-title{margin-top:20pt;break-after:avoid}
.sigs{display:grid;grid-template-columns:1fr 1fr;gap:16pt;margin-top:10pt}
.sig{border:1pt solid var(--line);border-radius:7pt;overflow:hidden;break-inside:avoid}
.sig .head{padding:10pt 14pt 0}
.sig .ink{position:relative;height:46pt;padding:0 14pt}
.sig .script{position:absolute;left:14pt;bottom:6pt;font-family:'Source Serif 4',Georgia,serif;font-style:italic;font-size:20pt;color:var(--dark);white-space:nowrap}
.sig .stamp{position:absolute;right:12pt;top:0;width:48pt;height:48pt;border-radius:50%;border:1.5pt solid var(--accent);color:var(--accent);display:flex;flex-direction:column;align-items:center;justify-content:center;font-size:5.5pt;font-weight:700;letter-spacing:.08em;line-height:1.3;transform:rotate(-10deg);opacity:.85;text-align:center}
.sig .line{margin:0 14pt;border-top:1pt solid var(--ink)}
.sig .signer{padding:7pt 14pt 10pt;font-family:'Source Serif 4',Georgia,serif;font-size:10pt;font-weight:700}
.sig .proof{padding:8pt 14pt;background:var(--tint);font-size:7pt;line-height:1.55;color:#4A5A52}
.sig .blank{padding:8pt 14pt 12pt;font-size:8pt;color:var(--muted);line-height:2.2}
.witnesses{display:grid;grid-template-columns:1fr 1fr;gap:16pt;margin-top:12pt;font-size:8.5pt;break-inside:avoid}
.ack{margin-top:14pt;padding:11pt 14pt;border-radius:7pt;background:#FBF7EE;border:1pt solid #EADBB8;break-inside:avoid}
.ack .label{color:#8A6420}
.ack p{font-family:'Source Serif 4',Georgia,serif;font-size:9pt;margin-top:4pt}
.verify{display:flex;gap:14pt;align-items:center;margin-top:16pt;padding-top:12pt;border-top:1pt solid var(--rule);break-inside:avoid}
.verify svg{width:58pt;height:58pt;flex-shrink:0}
.verify .t{font-size:8pt;line-height:1.6;color:#4A5A52}
.verify .t strong{font-size:9pt;color:var(--ink)}
.watermark{position:fixed;top:42%;left:0;right:0;text-align:center;font-family:'Space Grotesk',sans-serif;font-size:110pt;font-weight:700;color:rgba(183,134,44,.09);transform:rotate(-28deg);letter-spacing:.1em;pointer-events:none}
`

type Clause = { title: string; body: SafeHtml[] }

function clauses(t: AgreementTerms, terminatedAt: Date | null): Clause[] {
  const cur = t.rentCurrency
  const words = (a: string) =>
    html`${amountInWords(a, cur)} (${formatMoney(cur, a)})`
  const period = PERIOD_NOUN[t.rentFrequency]
  const out: Clause[] = []
  const add = (title: string, ...body: (SafeHtml | false | null)[]) =>
    out.push({ title, body: body.filter((b): b is SafeHtml => Boolean(b)) })

  const pr = t.premises
  const rooms = [
    pr.bedrooms != null
      ? `${pr.bedrooms} bedroom${pr.bedrooms === 1 ? '' : 's'}`
      : null,
    pr.bathrooms != null
      ? `${pr.bathrooms} bathroom${pr.bathrooms === 1 ? '' : 's'}`
      : null,
    ...pr.features,
  ].filter(Boolean) as string[]
  add(
    'The premises',
    html`<p>
      The Landlord lets to the Tenant Unit
      ${pr.unitLabel}${pr.unitType ? ` (${pr.unitType.toLowerCase()})` : ''},
      ${pr.complexName}${pr.address ? `, ${pr.address}` : ''},
      ${pr.cityName}${rooms.length ? `, with ${rooms.join(', ')}` : ''},
      together with the fixtures listed in the inventory signed at move-in.
    </p>`,
  )

  add(
    'Term',
    html`<p>
      The tenancy runs from ${formatDate(t.startedAt)} to
      ${formatDate(t.endsAt)}.${t.renewal === RenewalOption.BY_AGREEMENT
        ? ' It may be renewed by written agreement, at a rent reviewed in line with the Rent Act.'
        : t.renewal === RenewalOption.AUTOMATIC
          ? ' It renews for the same length on the same terms unless either party gives notice before it ends.'
          : t.renewal === RenewalOption.NONE
            ? ' It ends on the end date and is not renewable.'
            : ''}
    </p>`,
    terminatedAt &&
      html`<p>
        <span class="flag"
          >Terminated early on ${formatDate(terminatedAt)}.</span
        >
      </p>`,
  )

  add(
    'Rent',
    html`<p>
      The rent is ${words(t.rentAmount)} per ${period}, payable in advance on
      the first day of each ${period} of the tenancy, by mobile money, card or
      bank transfer through Smart Landlord, or in cash against a receipt. Rent
      is overdue five days after it falls due.
    </p>`,
  )

  if (t.advanceMonths > 0) {
    add(
      'Advance rent',
      html`<p>
        The Tenant pays ${t.advanceMonths}
        month${t.advanceMonths === 1 ? '' : 's'} of rent in advance on
        signing.${t.advanceMonths > 6
          ? html` <span class="flag"
              >Both parties acknowledge that section 25(5) of the Rent Act, 1963
              (Act 220) limits advance rent to six months, and that the Tenant
              pays the additional months of their own free will.</span
            >`
          : ''}
      </p>`,
    )
  }

  if (t.depositAmount && Number(t.depositAmount) > 0) {
    add(
      'Security deposit',
      html`<p>
        The Tenant pays a security deposit of ${words(t.depositAmount)}. The
        Landlord refunds
        it${t.depositRefundDays != null
          ? ` within ${t.depositRefundDays} days of`
          : ' after'}
        the end of the tenancy, less the cost of damage beyond fair wear and
        tear and any rent owed.
      </p>`,
    )
  }

  if (t.lateFeeAmount && Number(t.lateFeeAmount) > 0) {
    add(
      'Late payment',
      html`<p>
        Rent paid after it is overdue attracts a late fee of
        ${formatMoney(cur, t.lateFeeAmount)}${t.lateFeeCap
          ? `, up to ${formatMoney(cur, t.lateFeeCap)} for any one rent period`
          : ''}.
      </p>`,
    )
  }

  add(
    'Use of the premises',
    html`<p>
      The premises are let as a private
      residence${t.maxOccupants != null
        ? ` for no more than ${t.maxOccupants} occupant${t.maxOccupants === 1 ? '' : 's'}`
        : ''}.
      The Tenant shall not sublet, assign or part with possession, make
      structural alterations, or carry on any trade from the premises without
      the Landlord's written consent.
    </p>`,
  )

  if (t.utilities.length) {
    const by = (payer: 'TENANT' | 'LANDLORD') =>
      t.utilities.filter((u) => u.payer === payer).map((u) => u.item)
    const tenantPays = by('TENANT')
    const landlordPays = by('LANDLORD')
    add(
      'Utilities and services',
      html`<p>
        ${tenantPays.length
          ? html`The Tenant pays for ${tenantPays.join(', ')}. `
          : ''}${landlordPays.length
          ? html`The Landlord pays for ${landlordPays.join(', ')}.`
          : ''}
      </p>`,
    )
  }

  add(
    "The Landlord's obligations",
    html`<p>
      The Landlord shall give the Tenant quiet enjoyment of the premises, keep
      the structure and shared areas in good repair, issue a rent card, and
      register this agreement with the Rent Control Department within fourteen
      days of signing.
    </p>`,
  )

  add(
    'Inspections',
    html`<p>
      The parties inspect the premises together at move-in and at move-out. The
      Landlord may otherwise inspect at reasonable hours
      ${t.inspectionNoticeHours != null
        ? `after giving at least ${t.inspectionNoticeHours} hours' notice`
        : 'after giving reasonable notice'}.
    </p>`,
  )

  add(
    'Ending the tenancy',
    html`<p>
      The Tenant may end the tenancy by giving ${t.noticePeriodDays} days'
      written notice. The Landlord may recover possession only on the grounds
      and by the procedure in the Rent Act, 1963 (Act
      220).${t.earlyTermination ===
      EarlyTermination.ADVANCE_REFUNDED_AFTER_NOTICE
        ? ' If the Tenant leaves early, rent paid in advance for the time after the notice period ends is refunded.'
        : t.earlyTermination === EarlyTermination.ADVANCE_FORFEITED
          ? ' If the Tenant leaves early, rent paid in advance is not refunded.'
          : t.earlyTermination === EarlyTermination.NOT_ALLOWED
            ? ' The Tenant may not end the tenancy early except by agreement with the Landlord.'
            : ''}
    </p>`,
  )

  if (t.houseRules.length) {
    add(
      'House rules',
      html`<ol type="a">
        ${t.houseRules.map((r) => html`<li>${r}</li>`)}
      </ol>`,
    )
  }

  if (t.specialTerms) {
    add(
      'Special terms',
      html`${t.specialTerms.split(/\n{2,}/).map((p) => html`<p>${p}</p>`)}`,
    )
  }

  add(
    'Disputes and law',
    html`<p>
      The parties will first try to settle any dispute between themselves, and
      may then refer it to the Rent Control Department and the courts of Ghana.
      This agreement is governed by the laws of Ghana, including the Rent Act,
      1963 (Act 220), is the whole agreement between the parties, and if any
      part of it is invalid the rest remains in force.
    </p>`,
  )

  return out
}

function partyCard(
  role: 'Landlord' | 'Tenant',
  p: AgreementParty,
  sig: SignatureForPdf | undefined,
) {
  // What the signer declared when signing beats what we knew when sending
  const address = sig?.signerAddress ?? p.address
  const idType = sig?.signerIdType ?? p.idType
  const idNumber = sig?.signerIdNumber ?? p.idNumber
  const lines = [
    p.businessName ? `trading as ${p.businessName}` : null,
    address ? (role === 'Tenant' ? `of ${address}` : address) : null,
    idType && idNumber ? `${ID_TYPE[idType]} ${maskIdNumber(idNumber)}` : null,
    [p.phone, p.email].filter(Boolean).join(' · ') || null,
  ].filter(Boolean)
  return html`<div class="party ${role === 'Tenant' ? 'tenant' : ''}">
    <div class="label role">The ${role.toLowerCase()}</div>
    <div class="who">${partyName(p)}</div>
    <div class="lines">
      ${lines.map((l, i) => html`${i ? html`<br />` : ''}${l}`)}
    </div>
  </div>`
}

function signatureCard(
  role: 'Landlord' | 'Tenant',
  p: AgreementParty,
  sig?: SignatureForPdf,
) {
  if (!sig) {
    return html`<div class="sig">
      <div class="head label">The ${role.toLowerCase()}</div>
      <div class="ink"></div>
      <div class="line"></div>
      <div class="signer">${partyName(p)}</div>
      <div class="blank">Signature and date ______________________</div>
    </div>`
  }
  return html`<div class="sig">
    <div class="head label">The ${role.toLowerCase()}</div>
    <div class="ink">
      <div class="script">${sig.typedName}</div>
      <div class="stamp"><span>E-SIGNED</span><span>CODE VERIFIED</span></div>
    </div>
    <div class="line"></div>
    <div class="signer">${partyName(p)}</div>
    <div class="proof">
      Signed electronically on ${formatDateTime(sig.signedAt)}.<br />Code sent
      to
      ${sig.otpSentTo}${sig.ipAddress ? ` · from ${maskIp(sig.ipAddress)}` : ''}
    </div>
  </div>`
}

const witnessLine = (role: string, sig?: SignatureForPdf) =>
  html`<div>
    <div class="label">Witness for the ${role}</div>
    <div style="margin-top:3pt">
      ${sig?.witnessName
        ? html`<strong>${sig.witnessName}</strong>${[
              sig.witnessAddress,
              sig.witnessPhone,
            ]
              .filter(Boolean)
              .map((x) => ` · ${x}`)}`
        : html`<span class="muted"
            >Name, address and phone ______________________</span
          >`}
    </div>
  </div>`

const MARGIN = { top: 14, right: 16, bottom: 16, left: 16 }

export async function agreementJob(
  t: AgreementTerms,
  signing: AgreementSigning | undefined,
  opts: AgreementOptions = {},
): Promise<RenderJob> {
  const { draft = !signing, terminatedAt = null, logo = null } = opts
  const theme = themeFor(t.landlord.brandColor)
  const sig = (party: SignatureForPdf['party']) =>
    signing?.signatures.find((s) => s.party === party)
  const start = new Date(t.startedAt)
  const end = new Date(t.endsAt)

  const qr = signing
    ? await QRCode.toString(verifyUrl(signing.verificationCode), {
        type: 'svg',
        margin: 0,
        errorCorrectionLevel: 'M',
        color: { dark: theme.dark, light: '#FFFFFF' },
      })
    : null

  const reference = signing
    ? html`<div class="ref">
        Agreement <strong>v${signing.version}</strong><br />${signing.signatures
          .length === 2
          ? `Signed ${formatShortDate(signing.signatures[1].signedAt)}`
          : 'Awaiting signatures'}
      </div>`
    : html`<div class="ref">
        ${draft
          ? html`<span class="badge">DRAFT · NOT SIGNED</span>`
          : html`<strong>Copy of the agreed terms</strong><br />Not an e-signed
              original`}
      </div>`

  const body = html` ${draft ? html`<div class="watermark">DRAFT</div>` : ''}
    <div class="bar"></div>
    <div class="bar2"></div>
    ${letterhead(
      {
        name: t.landlord.businessName || partyName(t.landlord),
        address: t.landlord.address,
        contact:
          [t.landlord.phone, t.landlord.email].filter(Boolean).join(' · ') ||
          null,
        logo,
        monogram: initials(t.landlord).slice(0, 2),
      },
      reference,
    )}
    <div class="eyebrow">RESIDENTIAL</div>
    <h1>Tenancy Agreement</h1>
    <div class="where">
      Unit ${t.premises.unitLabel},
      ${t.premises.complexName}${t.premises.address
        ? `, ${t.premises.address}`
        : ''},
      ${t.premises.cityName}
    </div>

    <section class="terms" aria-label="Key terms">
      <div class="top">
        <div>
          <div class="label">Rent per ${PERIOD_NOUN[t.rentFrequency]}</div>
          <div class="big">
            ${formatMoneyShort(t.rentCurrency, t.rentAmount)}
          </div>
        </div>
        <div>
          <div class="label">Term</div>
          <div class="big">${termLength(start, end)}</div>
        </div>
        <div>
          <div class="label">Advance</div>
          <div class="big">
            ${t.advanceMonths ? `${t.advanceMonths} mo` : 'None'}
          </div>
        </div>
        <div>
          <div class="label">Deposit</div>
          <div class="big">
            ${t.depositAmount && Number(t.depositAmount) > 0
              ? formatMoneyShort(t.rentCurrency, t.depositAmount)
              : 'None'}
          </div>
        </div>
      </div>
      <div class="bottom">
        <div>
          <span class="muted">Starts</span>
          <strong>${formatDate(start)}</strong>
        </div>
        <div>
          <span class="muted">Ends</span> <strong>${formatDate(end)}</strong>
        </div>
        <div>
          <span class="muted">Notice to leave</span>
          <strong>${t.noticePeriodDays} days</strong>
        </div>
      </div>
    </section>

    <section class="parties" aria-label="Parties">
      ${partyCard('Landlord', t.landlord, sig('LANDLORD'))}
      ${partyCard('Tenant', t.tenant, sig('TENANT'))}
    </section>

    <div class="clauses">
      <p>
        <strong>This agreement</strong> is made between the Landlord and the
        Tenant named above, who agree as follows.
      </p>
      ${clauses(t, terminatedAt).map(
        (c, i) =>
          html`<div class="clause">
            <h2>${i + 1}. ${c.title}</h2>
            ${c.body}
          </div>`,
      )}
    </div>

    <div class="sigs-title avoid-break">
      <div class="label" style="color:var(--accent);letter-spacing:.2em">
        Signed by the parties
      </div>
      <p
        class="serif muted"
        style="font-style:italic;font-size:9pt;margin-top:3pt"
      >
        In witness of which the parties have signed this agreement on the dates
        shown.
      </p>
    </div>
    <section class="sigs">
      ${signatureCard('Landlord', t.landlord, sig('LANDLORD'))}
      ${signatureCard('Tenant', t.tenant, sig('TENANT'))}
    </section>
    <section class="witnesses">
      ${witnessLine('landlord', sig('LANDLORD'))}
      ${witnessLine('tenant', sig('TENANT'))}
    </section>

    <section class="ack">
      <div class="label">Acknowledgement</div>
      <p>
        The Tenant acknowledges receiving a rent card for this tenancy. The
        Landlord will register this agreement with the Rent Control Department
        within fourteen days of signing.
      </p>
    </section>

    ${signing && qr
      ? html`<section class="verify">
          ${raw(qr)}
          <div class="t">
            <strong>Check this copy is genuine</strong><br />Scan the code, or
            open ${verifyUrl(signing.verificationCode)}. Code
            <strong>${signing.verificationCode}</strong>. A genuine copy's
            SHA-256 fingerprint matches the one shown there.
          </div>
        </section>`
      : ''}`

  const signed = signing?.signatures.length === 2
  return {
    html: page('Tenancy Agreement', theme, CSS, body),
    footerHtml: footer(
      '',
      signing
        ? `Verify: ${signing.verificationCode}`
        : draft
          ? 'Draft: not signed'
          : `Generated ${formatShortDate(opts.now ?? new Date())}`,
      MARGIN.left,
      signed ? [initials(t.landlord), initials(t.tenant)] : ['', ''],
    ),
    paper: 'A4',
    margin: MARGIN,
  }
}
