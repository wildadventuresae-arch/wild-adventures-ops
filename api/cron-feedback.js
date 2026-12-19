// Tâches planifiées.
// - Sans paramètre : tous les jours à 20 h (Dubaï), message de suivi aux clients dont le tour est terminé.
// - ?job=cal : importe les bookings saisis directement dans Google Agenda (confirmés).
// - ?job=mail : relève la boîte de réservation par e-mail (MAIL_IMAP_*) et crée les bookings « à valider ».
//   Appelée par la planification (CRON_SECRET) ou depuis l'appli (session Direction / manager / réception).
//   (Même fichier pour rester sous la limite de 12 fonctions de l'offre gratuite Vercel.)
import { send, fail, makeDeps, requireStaff } from './_lib/http.js';
import { runFeedback } from './_lib/agent.js';
import { runMailSync, mailStatus } from './_lib/mail.js';
import { runCalImport, calImportStatus } from './_lib/gcalimport.js';

const cronOk = (req) => !!process.env.CRON_SECRET && req.headers.authorization === 'Bearer ' + process.env.CRON_SECRET;

export default async function handler(req, res) {
  const job = (/[?&]job=([a-z]+)/.exec(req.url || '') || [])[1] || 'feedback';
  try {
    if (job === 'cal' || job === 'calstatus') {
      const d = makeDeps();
      if (!cronOk(req)) await requireStaff(req, d.db);
      if (job === 'calstatus') return send(res, 200, await calImportStatus(d.db));
      return send(res, 200, await runCalImport(d));
    }
    if (job === 'mail' || job === 'mailstatus') {
      const d = makeDeps();
      if (!cronOk(req)) await requireStaff(req, d.db);
      if (job === 'mailstatus') return send(res, 200, await mailStatus(d.db));
      return send(res, 200, await runMailSync(d));
    }
    if (process.env.CRON_SECRET && !cronOk(req)) return send(res, 401, { error: 'non autorisé' });
    const d = makeDeps();
    if (!d.wa) return send(res, 200, { skipped: 'WhatsApp non configuré' });
    // Sans agent IA, personne ne trierait les réponses ni n'enverrait le lien d'avis au bon moment : on n'envoie pas la question.
    if (!d.claude) return send(res, 200, { skipped: 'agent IA non connecté' });
    return send(res, 200, await runFeedback(d));
  } catch (e) { return fail(res, e); }
}
