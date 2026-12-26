// 言語切替（functions側）。public/i18n.js と同じ言語・製品名を使う。
// 製品名はいずれも未確定の案（LP側と揃える）。日本語は従来のまま。
const LANGS = ["ja", "en", "de", "fr", "it", "ko", "zh"];
const PRODUCT_NAMES = {
  ja: "じぶんでサイト作成",
  en: "BUiLD YOUR SiTE YOURSELF",
  de: "Mach deine Website selbst",
  fr: "Crée ton site toi-même",
  it: "Crea il tuo sito da te",
  ko: "내 사이트 직접 만들기",
  zh: "自己做网站",
};

function normalizeLang(v) {
  if (!v || typeof v !== "string") return null;
  const code = v.trim().toLowerCase().split(/[-_]/)[0];
  return LANGS.includes(code) ? code : null;
}

// Accept-Language ヘッダーから対応言語を拾う（q値の順に見る簡易版）。
function langFromAcceptLanguage(header) {
  if (!header || typeof header !== "string") return null;
  const parts = header.split(",").map((p) => {
    const [tag, ...params] = p.trim().split(";");
    const q = params.map((x) => x.trim()).find((x) => x.startsWith("q="));
    return { tag, q: q ? parseFloat(q.slice(2)) || 0 : 1 };
  }).sort((a, b) => b.q - a.q);
  for (const p of parts) {
    const lang = normalizeLang(p.tag);
    if (lang) return lang;
  }
  return null;
}

function productName(lang) {
  return "DX-taro " + (PRODUCT_NAMES[normalizeLang(lang) || "ja"]);
}

// メール骨格の辞書。{name} {product} {email} {url} {plan} {ttl} {until} を差し込む。
// ここに無いメールは日本語のまま送る（件名だけ訳すものは SUBJECTS）。
const MAIL = {
  en: {
    contact: "If you have any questions, please feel free to contact us.",
    received: {
      subject: "Application received",
      body: ["{name}", "", "Thank you for applying for {product}.", "We have received your application as follows.", "", "Company: {company}", "Contact: {contact}", "Email: {email}", "Plan: {plan}", "", "Next, we will email you payment instructions.", "Please complete payment from the link in that email.", "Once payment is complete, you can start right away."],
    },
    checkout: {
      subject: "Payment instructions",
      button: "Open payment page",
      body: ["{name}", "", "Here are the payment instructions for {product}.", "Please complete payment from the link below.", "", "{url}", "", "The link is valid for 24 hours. If it expires, please contact us.", "Once payment is complete, you can log in with your registered email and start."],
    },
    activated: {
      subject: "Thank you for applying (getting started)",
      button: "Log in",
      body: ["{name}", "", "Thank you for applying for {product}.", "Your contract is complete and you can now start.", "", "Log in from the URL below with your registered email ({email})", "and the password you set at sign-up.", "", "{url}", "", "After logging in, issue an AI connection URL in the console and give it to your AI — then your AI can build your site."],
    },
    cancelRequest: {
      subject: "Cancellation instructions",
      button: "Cancel here",
      body: ["{name}", "", "Here are the cancellation instructions for {product}.", "If you wish to cancel, please proceed from the link below.", "", "{url}", "", "Opening the link alone does not cancel; cancellation is confirmed on the cancellation page.", "The link is valid for {ttl} hours. If it expires, please start again from the console.", "You can keep using the service until the day before your next payment date; billing then stops.", "", "If you did not request this, please ignore this email."],
    },
    cancelCompleted: {
      subject: "Cancellation completed",
      body: ["{name}", "", "Thank you for using {product}.", "Your cancellation is complete. You can keep using the paid period, and billing stops on the next payment date.", "Data is kept for 30 days after the contract ends, then deleted. While cancellation is pending you can undo it from the contract section of the console."],
    },
    cancelUndone: {
      subject: "Cancellation undone",
      body: ["{name}", "", "We have undone the scheduled cancellation of {product}.", "Your contract continues as before.", "", "If you did not request this, please contact us."],
    },
    receipt: {
      subject: "Receipt ({product})",
      button: "View invoice",
      body: ["{name}", "", "Thank you for your monthly payment for {product}.", "We have received it as follows.", "", "Plan: {plan}"],
    },
    paymentFailed: {
      subject: "We could not confirm your payment (please check your payment method)",
      button: "Update payment method",
      body: ["{name}", "", "We could not confirm the monthly payment for {product}.", "This may be due to an expired card or insufficient balance.", "", "Please update your payment method and pay from the page below.", "{url}", "", "Plan: {plan}", "", "Until payment is confirmed, your contract is suspended and site creation/publishing is unavailable. Once payment completes, it returns to normal automatically."],
    },
    helpAutoReply: {
      subject: "Inquiry received ({product})",
      body: ["{name}", "", "We have received your inquiry from the {product} help page.", "We will review it and get back to you.", "", "This is an automatic reply."],
    },
    checkoutReminder: {
      subject: "Payment instructions (your link has expired)",
      button: "Open sign-up page",
      body: ["{name}", "", "Thank you for applying for {product}.", "The payment link we sent has expired (valid for 24 hours).", "If you have not paid yet, please apply again with the same email address from the sign-up page below; we will send a new payment link.", "(Your password stays the same as first set.)", "", "{url}", "", "Plan: {plan}", "", "If you have already paid, please ignore this email."],
    },
    contractEnded: {
      subject: "Your contract has ended",
      body: ["{name}", "", "Thank you for using {product}.", "Your contract has ended.", "", "Site data is kept for 30 days after the contract ends, then deleted.", "If you apply again during that period, your data remains available.", "", "We hope to see you again."],
    },
  },
  de: {
    contact: "Bei Fragen kontaktieren Sie uns bitte jederzeit.",
    received: { subject: "Anmeldung erhalten", body: ["{name}", "", "Vielen Dank für Ihre Anmeldung bei {product}.", "Wir haben Ihre Anmeldung wie folgt erhalten.", "", "Firma: {company}", "Ansprechpartner: {contact}", "E-Mail: {email}", "Tarif: {plan}", "", "Als Nächstes senden wir Ihnen die Zahlungsanleitung per E-Mail.", "Bitte zahlen Sie über den Link in dieser E-Mail.", "Nach der Zahlung können Sie sofort starten."] },
    checkout: { subject: "Zahlungsanleitung", button: "Zahlungsseite öffnen", body: ["{name}", "", "Hier ist die Zahlungsanleitung für {product}.", "Bitte zahlen Sie über den folgenden Link.", "", "{url}", "", "Der Link ist 24 Stunden gültig. Ist er abgelaufen, kontaktieren Sie uns bitte.", "Nach der Zahlung können Sie sich mit Ihrer E-Mail anmelden und starten."] },
    activated: { subject: "Vielen Dank für Ihre Anmeldung (Startanleitung)", button: "Anmelden", body: ["{name}", "", "Vielen Dank für Ihre Anmeldung bei {product}.", "Ihr Vertrag ist abgeschlossen, Sie können jetzt starten.", "", "Melden Sie sich unter der folgenden URL mit Ihrer E-Mail ({email})", "und dem bei der Anmeldung gesetzten Passwort an.", "", "{url}", "", "Stellen Sie nach der Anmeldung in der Konsole eine KI-Verbindungs-URL aus und geben Sie sie Ihrer KI — dann kann Ihre KI Ihre Website erstellen."] },
    cancelRequest: { subject: "Kündigungsanleitung", button: "Hier kündigen", body: ["{name}", "", "Hier ist die Kündigungsanleitung für {product}.", "Wenn Sie kündigen möchten, fahren Sie über den folgenden Link fort.", "", "{url}", "", "Das Öffnen des Links allein kündigt nicht; die Kündigung wird auf der Kündigungsseite bestätigt.", "Der Link ist {ttl} Stunden gültig.", "Sie können den Dienst bis zum Tag vor dem nächsten Zahlungstermin weiter nutzen; danach endet die Abrechnung.", "", "Falls Sie dies nicht veranlasst haben, ignorieren Sie diese E-Mail bitte."] },
    cancelCompleted: { subject: "Kündigung abgeschlossen", body: ["{name}", "", "Vielen Dank für die Nutzung von {product}.", "Ihre Kündigung ist abgeschlossen. Der bezahlte Zeitraum bleibt nutzbar, die Abrechnung endet am nächsten Zahlungstermin.", "Daten werden 30 Tage nach Vertragsende aufbewahrt und dann gelöscht."] },
    cancelUndone: { subject: "Kündigung zurückgenommen", body: ["{name}", "", "Wir haben die geplante Kündigung von {product} zurückgenommen.", "Ihr Vertrag läuft wie bisher weiter.", "", "Falls Sie dies nicht veranlasst haben, kontaktieren Sie uns bitte."] },
    receipt: { subject: "Quittung ({product})", button: "Rechnung ansehen", body: ["{name}", "", "Vielen Dank für Ihre monatliche Zahlung für {product}.", "Wir haben sie wie folgt erhalten.", "", "Tarif: {plan}"] },
    paymentFailed: { subject: "Zahlung konnte nicht bestätigt werden (bitte Zahlungsmethode prüfen)", button: "Zahlungsmethode aktualisieren", body: ["{name}", "", "Wir konnten die monatliche Zahlung für {product} nicht bestätigen.", "Mögliche Gründe: abgelaufene Karte oder unzureichendes Guthaben.", "", "Bitte aktualisieren Sie Ihre Zahlungsmethode und zahlen Sie auf der folgenden Seite.", "{url}", "", "Tarif: {plan}", "", "Bis zur Bestätigung ist Ihr Vertrag ausgesetzt. Nach der Zahlung wird er automatisch wieder normal."] },
    helpAutoReply: { subject: "Anfrage erhalten ({product})", body: ["{name}", "", "Wir haben Ihre Anfrage über die Hilfe-Seite von {product} erhalten.", "Wir prüfen sie und melden uns.", "", "Dies ist eine automatische Antwort."] },
    checkoutReminder: { subject: "Zahlungsanleitung (Link abgelaufen)", button: "Anmeldeseite öffnen", body: ["{name}", "", "Vielen Dank für Ihre Anmeldung bei {product}.", "Der gesendete Zahlungslink ist abgelaufen (24 Stunden gültig).", "Falls Sie noch nicht gezahlt haben, melden Sie sich bitte mit derselben E-Mail-Adresse erneut an; wir senden einen neuen Link.", "", "{url}", "", "Tarif: {plan}"] },
    contractEnded: { subject: "Ihr Vertrag ist beendet", body: ["{name}", "", "Vielen Dank für die Nutzung von {product}.", "Ihr Vertrag ist beendet.", "", "Website-Daten werden 30 Tage nach Vertragsende aufbewahrt und dann gelöscht.", "Melden Sie sich in diesem Zeitraum erneut an, bleiben Ihre Daten verfügbar."] },
  },
  fr: {
    contact: "Pour toute question, n'hésitez pas à nous contacter.",
    received: { subject: "Inscription reçue", body: ["{name}", "", "Merci de votre inscription à {product}.", "Nous avons reçu votre inscription comme suit.", "", "Entreprise : {company}", "Contact : {contact}", "E-mail : {email}", "Formule : {plan}", "", "Nous vous enverrons ensuite les instructions de paiement par e-mail.", "Veuillez payer depuis le lien de cet e-mail.", "Une fois le paiement effectué, vous pouvez commencer immédiatement."] },
    checkout: { subject: "Instructions de paiement", button: "Ouvrir la page de paiement", body: ["{name}", "", "Voici les instructions de paiement pour {product}.", "Veuillez payer depuis le lien ci-dessous.", "", "{url}", "", "Le lien est valable 24 heures. S'il expire, contactez-nous.", "Une fois le paiement effectué, connectez-vous avec votre e-mail et commencez."] },
    activated: { subject: "Merci de votre inscription (guide de démarrage)", button: "Se connecter", body: ["{name}", "", "Merci de votre inscription à {product}.", "Votre contrat est terminé et vous pouvez commencer.", "", "Connectez-vous depuis l'URL ci-dessous avec votre e-mail ({email})", "et le mot de passe défini à l'inscription.", "", "{url}", "", "Après connexion, émettez une URL de connexion IA dans la console et donnez-la à votre IA : elle pourra créer votre site."] },
    cancelRequest: { subject: "Instructions de résiliation", button: "Résilier ici", body: ["{name}", "", "Voici les instructions de résiliation pour {product}.", "Si vous souhaitez résilier, poursuivez depuis le lien ci-dessous.", "", "{url}", "", "Ouvrir le lien ne résilie pas ; la résiliation est confirmée sur la page de résiliation.", "Le lien est valable {ttl} heures.", "Vous pouvez utiliser le service jusqu'à la veille de la prochaine échéance ; la facturation s'arrête ensuite.", "", "Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail."] },
    cancelCompleted: { subject: "Résiliation terminée", body: ["{name}", "", "Merci d'avoir utilisé {product}.", "Votre résiliation est terminée. La période payée reste utilisable et la facturation s'arrête à la prochaine échéance.", "Les données sont conservées 30 jours après la fin du contrat, puis supprimées."] },
    cancelUndone: { subject: "Résiliation annulée", body: ["{name}", "", "Nous avons annulé la résiliation programmée de {product}.", "Votre contrat continue comme avant.", "", "Si vous n'êtes pas à l'origine de cette demande, contactez-nous."] },
    receipt: { subject: "Reçu ({product})", button: "Voir la facture", body: ["{name}", "", "Merci pour votre paiement mensuel de {product}.", "Nous l'avons reçu comme suit.", "", "Formule : {plan}"] },
    paymentFailed: { subject: "Paiement non confirmé (vérifiez votre moyen de paiement)", button: "Mettre à jour le moyen de paiement", body: ["{name}", "", "Nous n'avons pas pu confirmer le paiement mensuel de {product}.", "Carte expirée ou solde insuffisant, par exemple.", "", "Mettez à jour votre moyen de paiement et payez depuis la page ci-dessous.", "{url}", "", "Formule : {plan}", "", "Jusqu'à confirmation, votre contrat est suspendu. Une fois le paiement effectué, tout redevient normal automatiquement."] },
    helpAutoReply: { subject: "Demande reçue ({product})", body: ["{name}", "", "Nous avons reçu votre demande depuis la page d'aide de {product}.", "Nous l'examinerons et reviendrons vers vous.", "", "Ceci est une réponse automatique."] },
    checkoutReminder: { subject: "Instructions de paiement (lien expiré)", button: "Ouvrir la page d'inscription", body: ["{name}", "", "Merci de votre inscription à {product}.", "Le lien de paiement envoyé a expiré (valable 24 heures).", "Si vous n'avez pas encore payé, réinscrivez-vous avec la même adresse e-mail ; nous enverrons un nouveau lien.", "", "{url}", "", "Formule : {plan}"] },
    contractEnded: { subject: "Votre contrat est terminé", body: ["{name}", "", "Merci d'avoir utilisé {product}.", "Votre contrat est terminé.", "", "Les données du site sont conservées 30 jours après la fin du contrat, puis supprimées.", "Si vous vous réinscrivez pendant cette période, vos données restent disponibles."] },
  },
  it: {
    contact: "Per qualsiasi domanda, contattaci pure.",
    received: { subject: "Iscrizione ricevuta", body: ["{name}", "", "Grazie per l'iscrizione a {product}.", "Abbiamo ricevuto la tua iscrizione come segue.", "", "Azienda: {company}", "Referente: {contact}", "E-mail: {email}", "Piano: {plan}", "", "Ti invieremo poi le istruzioni di pagamento via e-mail.", "Paga dal link in quell'e-mail.", "Completato il pagamento, puoi iniziare subito."] },
    checkout: { subject: "Istruzioni di pagamento", button: "Apri pagina di pagamento", body: ["{name}", "", "Ecco le istruzioni di pagamento per {product}.", "Paga dal link qui sotto.", "", "{url}", "", "Il link è valido 24 ore. Se scade, contattaci.", "Completato il pagamento, accedi con la tua e-mail e inizia."] },
    activated: { subject: "Grazie per l'iscrizione (guida per iniziare)", button: "Accedi", body: ["{name}", "", "Grazie per l'iscrizione a {product}.", "Il contratto è completato e puoi iniziare.", "", "Accedi dall'URL qui sotto con la tua e-mail ({email})", "e la password impostata all'iscrizione.", "", "{url}", "", "Dopo l'accesso, genera un URL di connessione IA nella console e dallo alla tua IA: potrà creare il tuo sito."] },
    cancelRequest: { subject: "Istruzioni di disdetta", button: "Disdici qui", body: ["{name}", "", "Ecco le istruzioni di disdetta per {product}.", "Se vuoi disdire, procedi dal link qui sotto.", "", "{url}", "", "Aprire il link non disdice; la disdetta si conferma nella pagina di disdetta.", "Il link è valido {ttl} ore.", "Puoi usare il servizio fino al giorno prima del prossimo pagamento; poi la fatturazione si ferma.", "", "Se non hai richiesto tu, ignora questa e-mail."] },
    cancelCompleted: { subject: "Disdetta completata", body: ["{name}", "", "Grazie per aver usato {product}.", "La disdetta è completata. Il periodo pagato resta utilizzabile e la fatturazione si ferma al prossimo pagamento.", "I dati sono conservati 30 giorni dopo la fine del contratto, poi eliminati."] },
    cancelUndone: { subject: "Disdetta annullata", body: ["{name}", "", "Abbiamo annullato la disdetta programmata di {product}.", "Il contratto continua come prima.", "", "Se non hai richiesto tu, contattaci."] },
    receipt: { subject: "Ricevuta ({product})", button: "Vedi fattura", body: ["{name}", "", "Grazie per il pagamento mensile di {product}.", "Lo abbiamo ricevuto come segue.", "", "Piano: {plan}"] },
    paymentFailed: { subject: "Pagamento non confermato (controlla il metodo di pagamento)", button: "Aggiorna metodo di pagamento", body: ["{name}", "", "Non abbiamo potuto confermare il pagamento mensile di {product}.", "Ad esempio carta scaduta o saldo insufficiente.", "", "Aggiorna il metodo di pagamento e paga dalla pagina qui sotto.", "{url}", "", "Piano: {plan}", "", "Fino alla conferma il contratto è sospeso. Completato il pagamento, torna normale automaticamente."] },
    helpAutoReply: { subject: "Richiesta ricevuta ({product})", body: ["{name}", "", "Abbiamo ricevuto la tua richiesta dalla pagina di aiuto di {product}.", "La esamineremo e ti ricontatteremo.", "", "Questa è una risposta automatica."] },
    checkoutReminder: { subject: "Istruzioni di pagamento (link scaduto)", button: "Apri pagina di iscrizione", body: ["{name}", "", "Grazie per l'iscrizione a {product}.", "Il link di pagamento inviato è scaduto (valido 24 ore).", "Se non hai ancora pagato, iscriviti di nuovo con la stessa e-mail; invieremo un nuovo link.", "", "{url}", "", "Piano: {plan}"] },
    contractEnded: { subject: "Il tuo contratto è terminato", body: ["{name}", "", "Grazie per aver usato {product}.", "Il contratto è terminato.", "", "I dati del sito sono conservati 30 giorni dopo la fine del contratto, poi eliminati.", "Se ti iscrivi di nuovo in quel periodo, i dati restano disponibili."] },
  },
  ko: {
    contact: "궁금한 점이 있으시면 언제든 문의해 주세요.",
    received: { subject: "신청이 접수되었습니다", body: ["{name}", "", "{product}에 신청해 주셔서 감사합니다.", "아래 내용으로 신청을 접수했습니다.", "", "회사명: {company}", "담당자: {contact}", "이메일: {email}", "플랜: {plan}", "", "다음으로 결제 안내 메일을 보내드립니다.", "메일에 적힌 링크에서 결제 절차를 진행해 주세요.", "결제가 완료되면 바로 이용을 시작할 수 있습니다."] },
    checkout: { subject: "결제 안내", button: "결제 페이지 열기", body: ["{name}", "", "{product} 결제 안내입니다.", "아래 링크에서 결제 절차를 진행해 주세요.", "", "{url}", "", "링크 유효기간은 발행 후 24시간입니다. 만료된 경우 문의해 주세요.", "결제가 완료되면 등록하신 이메일로 로그인해 이용할 수 있습니다."] },
    activated: { subject: "신청해 주셔서 감사합니다(이용 시작 안내)", button: "로그인하기", body: ["{name}", "", "{product}에 신청해 주셔서 감사합니다.", "계약이 완료되어 이용을 시작할 수 있게 되었습니다.", "", "아래 URL에서 등록하신 이메일({email})과", "신청 시 설정한 비밀번호로 로그인해 주세요.", "", "{url}", "", "로그인 후 관리 화면에서 AI 연결 URL을 발행해 당신의 AI에게 주면 AI가 사이트를 만들 수 있게 됩니다."] },
    cancelRequest: { subject: "해지 절차 안내", button: "해지는 여기에서", body: ["{name}", "", "{product} 해지 절차 안내입니다.", "해지를 원하시면 아래 링크에서 절차를 진행해 주세요.", "", "{url}", "", "링크를 여는 것만으로는 해지되지 않으며, 해지 페이지에서 확정됩니다.", "링크 유효기간은 발행 후 {ttl}시간입니다.", "해지 후에도 다음 결제일 전날까지 이용할 수 있으며 이후 청구는 중단됩니다.", "", "본인이 요청한 것이 아니면 이 메일을 폐기해 주세요."] },
    cancelCompleted: { subject: "해지 절차가 완료되었습니다", body: ["{name}", "", "{product}를 이용해 주셔서 감사합니다.", "해지 절차가 완료되었습니다. 결제하신 기간은 그대로 이용할 수 있고 다음 결제일에 청구가 멈춥니다.", "계약 종료 후 30일간 데이터를 보관한 뒤 삭제합니다."] },
    cancelUndone: { subject: "해지 취소가 완료되었습니다", body: ["{name}", "", "{product}의 해지 예약을 취소했습니다.", "계약은 그대로 계속됩니다.", "", "본인이 요청한 것이 아니면 문의해 주세요."] },
    receipt: { subject: "영수증({product})", button: "청구서 확인하기", body: ["{name}", "", "{product} 월 요금을 결제해 주셔서 감사합니다.", "아래 내용으로 수령했습니다.", "", "플랜: {plan}"] },
    paymentFailed: { subject: "결제를 확인할 수 없었습니다(결제 수단 확인 부탁드립니다)", button: "결제 수단 업데이트하기", body: ["{name}", "", "{product} 월 요금 결제를 확인할 수 없었습니다.", "카드 만료나 잔액 부족 등이 원인일 수 있습니다.", "", "아래 페이지에서 결제 수단을 업데이트하고 결제해 주세요.", "{url}", "", "플랜: {plan}", "", "결제가 확인될 때까지 계약은 중단 상태가 됩니다. 결제가 완료되면 자동으로 정상 상태로 돌아갑니다."] },
    helpAutoReply: { subject: "문의가 접수되었습니다({product})", body: ["{name}", "", "{product} 도움말에서의 문의를 접수했습니다.", "내용을 확인한 뒤 다시 연락드리겠습니다.", "", "이 메일은 자동 회신입니다."] },
    checkoutReminder: { subject: "결제 절차 안내(링크 유효기간 만료)", button: "신청 페이지 열기", body: ["{name}", "", "{product}에 신청해 주셔서 감사합니다.", "보내드린 결제 링크의 유효기간(발행 후 24시간)이 지났습니다.", "아직 결제하지 않으셨다면 아래 신청 페이지에서 같은 이메일로 다시 신청해 주세요. 새 결제 링크를 보내드립니다.", "", "{url}", "", "플랜: {plan}"] },
    contractEnded: { subject: "계약이 종료되었습니다", body: ["{name}", "", "{product}를 이용해 주셔서 감사합니다.", "계약이 종료되었습니다.", "", "사이트 데이터는 계약 종료 후 30일간 보관한 뒤 삭제합니다.", "보관 기간 중 다시 신청하시면 데이터를 그대로 이용할 수 있습니다."] },
  },
  zh: {
    contact: "如有疑问，请随时联系我们。",
    received: { subject: "申请已受理", body: ["{name}", "", "感谢您申请 {product}。", "我们已按以下内容受理您的申请。", "", "公司名称：{company}", "联系人：{contact}", "邮箱：{email}", "套餐：{plan}", "", "接下来我们会发送付款说明邮件。", "请通过邮件中的链接完成付款。", "付款完成后即可立即开始使用。"] },
    checkout: { subject: "付款说明", button: "打开付款页面", body: ["{name}", "", "这是 {product} 的付款说明。", "请通过以下链接完成付款。", "", "{url}", "", "链接有效期为发行后 24 小时。如已过期请联系我们。", "付款完成后，可用注册邮箱登录并开始使用。"] },
    activated: { subject: "感谢申请（开始使用说明）", button: "登录", body: ["{name}", "", "感谢您申请 {product}。", "合约已完成，现在可以开始使用。", "", "请通过以下链接，使用注册邮箱（{email}）", "和申请时设置的密码登录。", "", "{url}", "", "登录后，在管理后台发行 AI 连接链接并交给您的 AI，AI 就能制作网站了。"] },
    cancelRequest: { subject: "取消合约说明", button: "在此取消", body: ["{name}", "", "这是 {product} 的取消说明。", "如需取消，请通过以下链接办理。", "", "{url}", "", "仅打开链接不会取消，需在取消页面确认。", "链接有效期为发行后 {ttl} 小时。", "取消后仍可使用至下次付款日前一天，之后停止收费。", "", "如非本人操作，请忽略此邮件。"] },
    cancelCompleted: { subject: "取消手续已完成", body: ["{name}", "", "感谢您使用 {product}。", "取消手续已完成。已付期间仍可使用，下次付款日停止收费。", "合约结束后数据保留 30 天，随后删除。"] },
    cancelUndone: { subject: "已撤销取消", body: ["{name}", "", "我们已撤销 {product} 的取消预约。", "合约将照常继续。", "", "如非本人操作，请联系我们。"] },
    receipt: { subject: "收据（{product}）", button: "查看账单", body: ["{name}", "", "感谢您支付 {product} 的月费。", "我们已按以下内容收到。", "", "套餐：{plan}"] },
    paymentFailed: { subject: "未能确认付款（请检查付款方式）", button: "更新付款方式", body: ["{name}", "", "我们未能确认 {product} 的月费付款。", "可能是卡片过期或余额不足。", "", "请通过以下页面更新付款方式并付款。", "{url}", "", "套餐：{plan}", "", "在确认付款前合约处于暂停状态。付款完成后将自动恢复正常。"] },
    helpAutoReply: { subject: "咨询已受理（{product}）", body: ["{name}", "", "我们已收到您通过 {product} 帮助页面发送的咨询。", "我们会确认内容后回复您。", "", "此为自动回复邮件。"] },
    checkoutReminder: { subject: "付款说明（链接已过期）", button: "打开申请页面", body: ["{name}", "", "感谢您申请 {product}。", "我们发送的付款链接已过期（有效期 24 小时）。", "如尚未付款，请通过以下申请页面使用相同邮箱重新申请，我们会发送新链接。", "", "{url}", "", "套餐：{plan}"] },
    contractEnded: { subject: "您的合约已结束", body: ["{name}", "", "感谢您使用 {product}。", "您的合约已结束。", "", "网站数据在合约结束后保留 30 天，随后删除。", "如在保留期内重新申请，数据仍可继续使用。"] },
  },
};

function fill(template, vars) {
  return String(template).replace(/\{(\w+)\}/g, (m, k) => (vars && vars[k] != null ? String(vars[k]) : m));
}

// kind のメール骨格を lang で返す。ja / 未対応は null（呼び出し側は従来文面）。
function mailTemplate(lang, kind, vars) {
  const l = normalizeLang(lang);
  if (!l || l === "ja" || !MAIL[l] || !MAIL[l][kind]) return null;
  const t = MAIL[l][kind];
  const v = { product: productName(l), ...(vars || {}) };
  return {
    subject: fill(t.subject, v),
    button: t.button ? fill(t.button, v) : null,
    lines: t.body.map((line) => fill(line, v)),
    contact: MAIL[l].contact,
  };
}

// AI連携URLを開いた時の人間・AI向け表示の辞書。
const CONNECT = {
  en: { connected: "Connected. You are linked to the {product} AI window.", sites: "Sites ({n}):", noSites: "- No sites yet", unnamed: "(unnamed)", draft: " (draft)", published: " published", unpublished: " unpublished", remaining: "Remaining:", next: "Next step: ", connect: "Please connect to {product}.", guide: "Connection guide (read first): https://dx-taro.web.app/ai-connect.html", base: "API base URL: ", baseNote: "Append paths to this base URL. No auth header is needed (the URL itself is the key).", first: "First, call GET {base}/setup-status to confirm the connection.", siteList: "Site list: GET {base}/sites. Use the same base URL for all following API calls.", alt: "If you can send headers, you may instead use API base URL https://dx-taro.web.app/api/v1 with auth header X-AI-Key: {key}.", manual: "Once confirmed, read the manual https://dx-taro.web.app/ai-manual.html, check the site list and progress memos, and report the current state.", note: "Note: this AI connection URL can be opened any number of times within 30 minutes of first opening. Save the API base URL above. After 30 minutes this text is no longer shown, but the base URL keeps working until the key is revoked.", goneUsed: "This AI connection URL can no longer be shown because 30 minutes have passed since it was first opened.", goneExpired: "This AI connection URL has expired (24 hours from issue).", goneNotFound: "This AI connection URL was not found. Please check the URL is not truncated.", reissue: "To connect, issue a new AI connection URL in the console's AI window and give it to your AI." },
  de: { connected: "Verbunden. Sie sind mit dem KI-Fenster von {product} verbunden.", sites: "Websites ({n}):", noSites: "- Noch keine Websites", unnamed: "(ohne Namen)", draft: " (Entwurf)", published: " veröffentlicht", unpublished: " unveröffentlicht", remaining: "Noch offen:", next: "Nächster Schritt: ", connect: "Bitte verbinden Sie sich mit {product}.", guide: "Verbindungsanleitung (zuerst lesen): https://dx-taro.web.app/ai-connect.html", base: "API-Basis-URL: ", baseNote: "Hängen Sie Pfade an diese Basis-URL. Kein Auth-Header nötig (die URL selbst ist der Schlüssel).", first: "Rufen Sie zuerst GET {base}/setup-status auf, um die Verbindung zu bestätigen.", siteList: "Website-Liste: GET {base}/sites. Nutzen Sie für alle weiteren API-Aufrufe dieselbe Basis-URL.", alt: "Mit Headern geht auch API-Basis-URL https://dx-taro.web.app/api/v1 mit Auth-Header X-AI-Key: {key}.", manual: "Lesen Sie nach der Bestätigung die Anleitung https://dx-taro.web.app/ai-manual.html, prüfen Sie Website-Liste und Fortschrittsnotizen und berichten Sie den Stand.", note: "Hinweis: Diese KI-Verbindungs-URL kann innerhalb von 30 Minuten nach dem ersten Öffnen beliebig oft geöffnet werden. Notieren Sie die API-Basis-URL oben. Nach 30 Minuten wird dieser Text nicht mehr gezeigt, die Basis-URL funktioniert aber weiter, bis der Schlüssel widerrufen wird.", goneUsed: "Diese KI-Verbindungs-URL kann nicht mehr angezeigt werden, da seit dem ersten Öffnen 30 Minuten vergangen sind.", goneExpired: "Diese KI-Verbindungs-URL ist abgelaufen (24 Stunden ab Ausstellung).", goneNotFound: "Diese KI-Verbindungs-URL wurde nicht gefunden. Prüfen Sie, ob die URL abgeschnitten ist.", reissue: "Stellen Sie zum Verbinden in der Konsole eine neue KI-Verbindungs-URL aus und geben Sie sie Ihrer KI." },
  fr: { connected: "Connecté. Vous êtes relié à la fenêtre IA de {product}.", sites: "Sites ({n}) :", noSites: "- Aucun site pour le moment", unnamed: "(sans nom)", draft: " (brouillon)", published: " publié", unpublished: " non publié", remaining: "Restant :", next: "Prochaine étape : ", connect: "Veuillez vous connecter à {product}.", guide: "Guide de connexion (à lire d'abord) : https://dx-taro.web.app/ai-connect.html", base: "URL de base de l'API : ", baseNote: "Ajoutez les chemins à cette URL de base. Aucun en-tête d'authentification requis (l'URL est la clé).", first: "Appelez d'abord GET {base}/setup-status pour confirmer la connexion.", siteList: "Liste des sites : GET {base}/sites. Utilisez la même URL de base pour tous les appels suivants.", alt: "Avec des en-têtes, vous pouvez aussi utiliser l'URL de base https://dx-taro.web.app/api/v1 avec l'en-tête X-AI-Key : {key}.", manual: "Une fois confirmé, lisez le manuel https://dx-taro.web.app/ai-manual.html, vérifiez la liste des sites et les notes d'avancement, puis rapportez l'état.", note: "Note : cette URL de connexion IA peut être ouverte autant de fois que nécessaire dans les 30 minutes suivant la première ouverture. Notez l'URL de base ci-dessus. Après 30 minutes ce texte n'est plus affiché, mais l'URL de base continue de fonctionner jusqu'à révocation de la clé.", goneUsed: "Cette URL de connexion IA ne peut plus être affichée car 30 minutes se sont écoulées depuis la première ouverture.", goneExpired: "Cette URL de connexion IA a expiré (24 heures après émission).", goneNotFound: "Cette URL de connexion IA est introuvable. Vérifiez qu'elle n'est pas tronquée.", reissue: "Pour vous connecter, émettez une nouvelle URL de connexion IA dans la console et donnez-la à votre IA." },
  it: { connected: "Connesso. Sei collegato alla finestra IA di {product}.", sites: "Siti ({n}):", noSites: "- Ancora nessun sito", unnamed: "(senza nome)", draft: " (bozza)", published: " pubblicato", unpublished: " non pubblicato", remaining: "Da fare:", next: "Prossimo passo: ", connect: "Connettiti a {product}.", guide: "Guida alla connessione (leggi prima): https://dx-taro.web.app/ai-connect.html", base: "URL base API: ", baseNote: "Aggiungi i percorsi a questo URL base. Nessun header di autenticazione (l'URL è la chiave).", first: "Prima chiama GET {base}/setup-status per confermare la connessione.", siteList: "Elenco siti: GET {base}/sites. Usa lo stesso URL base per tutte le chiamate successive.", alt: "Con gli header puoi usare anche l'URL base https://dx-taro.web.app/api/v1 con header X-AI-Key: {key}.", manual: "Una volta confermato, leggi il manuale https://dx-taro.web.app/ai-manual.html, controlla elenco siti e note di avanzamento e riferisci lo stato.", note: "Nota: questo URL di connessione IA può essere aperto più volte entro 30 minuti dalla prima apertura. Annota l'URL base qui sopra. Dopo 30 minuti questo testo non viene più mostrato, ma l'URL base continua a funzionare finché la chiave non viene revocata.", goneUsed: "Questo URL di connessione IA non può più essere mostrato perché sono passati 30 minuti dalla prima apertura.", goneExpired: "Questo URL di connessione IA è scaduto (24 ore dall'emissione).", goneNotFound: "URL di connessione IA non trovato. Controlla che non sia troncato.", reissue: "Per connetterti, genera un nuovo URL di connessione IA nella console e dallo alla tua IA." },
  ko: { connected: "연결되었습니다. {product} AI 창구에 연결되었습니다.", sites: "사이트 목록({n}건):", noSites: "- 아직 사이트가 없습니다", unnamed: "(이름 없음)", draft: "(시작품)", published: " 공개됨", unpublished: " 미공개", remaining: "남은 일:", next: "다음 단계: ", connect: "{product}에 연결해 주세요.", guide: "연결 가이드(먼저 읽어 주세요): https://dx-taro.web.app/ai-connect.html", base: "API 베이스 URL: ", baseNote: "이 베이스 URL 뒤에 경로를 붙여 호출해 주세요. 인증 헤더는 필요 없습니다(URL 자체가 키입니다).", first: "먼저 GET {base}/setup-status를 호출해 연결을 확인해 주세요.", siteList: "사이트 목록은 GET {base}/sites 입니다. 이후 API도 같은 베이스 URL을 사용해 주세요.", alt: "헤더를 붙일 수 있는 환경에서는 API 베이스 URL https://dx-taro.web.app/api/v1 에 인증 헤더 X-AI-Key: {key} 를 붙여도 같습니다.", manual: "확인되면 설명서 https://dx-taro.web.app/ai-manual.html 를 읽고 사이트 목록과 진행 메모를 확인해 현재 상태를 보고해 주세요.", note: "※이 AI 연결 URL은 처음 연 뒤 30분 이내라면 몇 번이든 열 수 있습니다. 위 API 베이스 URL을 기록해 두세요. 30분이 지나면 이 본문은 표시되지 않지만 베이스 URL 연결은 키가 무효화될 때까지 사용할 수 있습니다.", goneUsed: "이 AI 연결 URL은 처음 연 뒤 30분이 지나 더 이상 표시할 수 없습니다.", goneExpired: "이 AI 연결 URL은 만료되었습니다(발행 후 24시간).", goneNotFound: "이 AI 연결 URL을 찾을 수 없습니다. URL이 중간에 잘리지 않았는지 확인해 주세요.", reissue: "연결하려면 관리 화면의 AI 창구에서 AI 연결 URL을 새로 발행해 AI에게 주세요." },
  zh: { connected: "已连接。已连接到 {product} 的 AI 窗口。", sites: "网站列表（{n} 个）：", noSites: "- 还没有网站", unnamed: "（无名称）", draft: "（试作）", published: " 已发布", unpublished: " 未发布", remaining: "待办事项：", next: "下一步：", connect: "请连接到 {product}。", guide: "连接指南（请先阅读）：https://dx-taro.web.app/ai-connect.html", base: "API 基础地址：", baseNote: "请在此基础地址后接路径调用。无需认证头（链接本身即密钥）。", first: "请先调用 GET {base}/setup-status 确认连接。", siteList: "网站列表为 GET {base}/sites。后续 API 也使用同一基础地址。", alt: "如可发送请求头，也可使用 API 基础地址 https://dx-taro.web.app/api/v1 并加认证头 X-AI-Key: {key}。", manual: "确认后请阅读说明书 https://dx-taro.web.app/ai-manual.html，查看网站列表和进度备忘，并报告当前状态。", note: "※此 AI 连接链接在首次打开后 30 分钟内可多次打开。请记下上面的 API 基础地址。30 分钟后本文不再显示，但基础地址在密钥失效前仍可使用。", goneUsed: "此 AI 连接链接自首次打开已超过 30 分钟，无法再显示。", goneExpired: "此 AI 连接链接已过期（发行后 24 小时）。", goneNotFound: "未找到此 AI 连接链接，请确认链接未被截断。", reissue: "如需连接，请在管理后台的 AI 窗口重新发行 AI 连接链接并交给 AI。" },
};

function connectStrings(lang) {
  const l = normalizeLang(lang);
  if (!l || l === "ja" || !CONNECT[l]) return null;
  const out = {};
  for (const [k, v] of Object.entries(CONNECT[l])) out[k] = fill(v, { product: productName(l) });
  return out;
}

module.exports = { LANGS, PRODUCT_NAMES, normalizeLang, langFromAcceptLanguage, productName, mailTemplate, connectStrings, fill };
