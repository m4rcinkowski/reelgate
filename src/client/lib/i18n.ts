type Locale = 'en' | 'pl';

function detectLocale(): Locale {
  if (typeof navigator === 'undefined') return 'en';
  const candidates =
    Array.isArray(navigator.languages) && navigator.languages.length > 0
      ? navigator.languages
      : [navigator.language];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const base = candidate.toLowerCase().split('-')[0];
    if (base === 'pl') return 'pl';
    if (base === 'en') return 'en';
  }
  return 'en';
}

export const locale: Locale = detectLocale();
export const intlLocale = locale === 'pl' ? 'pl-PL' : 'en-US';

if (typeof document !== 'undefined') {
  document.documentElement.lang = locale;
}

const en: Record<string, string> = {
  'landing.note': 'Private video links',
  'landing.kicker': 'One private link per video.',
  'landing.title': 'Share one video. Nothing else.',
  'landing.copy':
    'Paste a YouTube, Instagram, or Facebook link, approve the video, and send a private link. Whoever opens it sees only that video in a simple fullscreen player, with no recommendations, search, or links to other sites.',
  'landing.parentSignIn': 'Parent sign in',

  'error.network': "Couldn't reach ReelGate. Check your connection and try again.",
  'error.generic': 'Something went wrong. Try again.',
  'error.passkeyCancelled': 'Passkey confirmation was cancelled.',
  'error.cancelled': 'Cancelled.',
  'error.invalid_url': 'That link is not a YouTube, Instagram, or Facebook video link.',
  'error.invalid_request': 'Invalid request.',
  'error.internal': 'Something went wrong. Try again.',
  'error.bad_origin': 'Request origin not allowed.',
  'error.setup_complete': 'Parent setup is already complete.',
  'error.invalid_setup_code': 'That setup code does not match.',
  'error.passkey_failed': 'Passkey verification failed. Try again.',
  'error.not_signed_in': 'Sign in with your parent passkey again.',
  'error.step_up_required': 'Confirm this action with your passkey.',
  'error.challenge_expired': 'Passkey request expired. Try again.',
  'error.setup_required': 'Set up the first parent passkey first.',
  'error.not_found': 'Not found.',
  'error.link_revoked': 'Removed links cannot be extended.',
  'error.link_unavailable': 'This link is no longer active.',
  'error.viewer_required': 'Open your private link again.',
  'error.session_required': 'Open your private link again.',
  'error.comments_disabled': 'Comments are not enabled for this video.',
  'error.playback_unavailable': 'Playback is unavailable. Reload the page.',
  'error.invalid_mode': 'Playback is unavailable. Reload the page.',
  'error.hifi_not_allowed': 'High quality is not enabled for this link.',
  'error.track_not_found': 'Playback is unavailable. Reload the page.',
  'error.video_unavailable':
    'This video is not available to approve. It may be private, age-restricted, or region-blocked.',
  'error.video_service_unavailable': 'The video service is temporarily unavailable. Try again.',
  'error.instagram_unavailable':
    "This Instagram post isn't available. Only public single-video posts can be approved.",
  'error.instagram_unsupported':
    "This Instagram post can't be stored. Only a single public video with an H.264/AAC MP4 is supported.",
  'error.facebook_unavailable':
    "This Facebook video isn't available. Only public single videos can be approved.",
  'error.facebook_unsupported':
    "This Facebook video can't be stored. Only a single public video with an H.264/AAC MP4 is supported.",
  'error.media_too_large': 'This video is too large to store.',
  'error.storage_full': 'Storage is full. Remove an approved video first.',
  'error.request_failed': 'Something went wrong. Try again.',

  'parent.pageTitle': 'ReelGate · Parent',
  'parent.setup.codeRequired': 'Enter the setup code from the container.',
  'parent.auth.title': 'Private video links, protected by a passkey.',
  'parent.auth.lead':
    'Paste a video link, choose how long the link stays active, and share it. Whoever opens it sees only the approved video, with no recommendations, search, or links out.',
  'parent.auth.step1': 'Paste a YouTube, Instagram, or Facebook link.',
  'parent.auth.step2': 'Create a private link and send it on.',
  'parent.auth.step3': 'Extend or remove it whenever you change your mind.',
  'parent.setup.heading': 'Create your parent passkey',
  'parent.setup.copy':
    "Use this device's screen lock, fingerprint, or password manager. You'll use the passkey to sign in and confirm every change.",
  'parent.setup.codeLabel': 'Setup code',
  'parent.setup.codePlaceholder': 'Code from the container',
  'parent.setup.codeHintBefore': 'Also kept at',
  'parent.setup.codeHintAfter': 'on the ReelGate container.',
  'parent.setup.creating': 'Creating passkey…',
  'parent.setup.create': 'Create parent passkey',
  'parent.login.heading': 'Welcome back.',
  'parent.login.lead':
    'Sign in with the parent passkey on this device. Every approval, extension, and removal asks for a fresh passkey confirmation.',
  'parent.login.cardHeading': 'Parent sign in',
  'parent.login.cardCopy': 'Use the passkey saved on this device. Nothing to type.',
  'parent.login.waiting': 'Waiting for passkey…',
  'parent.login.button': 'Sign in with a passkey',

  'parent.ticket.kicker': 'Private link ready',
  'parent.ticket.copyLabel': 'Private link',
  'parent.ticket.copy': 'Copy link',
  'parent.ticket.copied': 'Copied',
  'parent.ticket.note':
    'Active until {date}. Anyone with this link can watch the clip until it expires or you remove it. You can reopen it from the clip title below.',
  'parent.ticket.dismiss': 'Dismiss',

  'parent.card.approved': 'Approved {date}',
  'parent.card.providerYoutube': 'YouTube',
  'parent.card.providerInstagram': 'Instagram',
  'parent.card.providerFacebook': 'Facebook',
  'parent.card.highQualityOn': 'High quality on',
  'parent.card.highQualityOff': 'High quality off',
  'parent.card.descriptionOn': 'Description on',
  'parent.card.descriptionOff': 'Description off',
  'parent.card.commentsOn': 'Comments on',
  'parent.card.commentsOff': 'Comments off',
  'parent.card.storedMedia': 'Stored {size}',
  'parent.card.active': 'Active',
  'parent.card.expired': 'Expired',
  'parent.card.removed': 'Removed',
  'parent.card.removedAt': 'Removed {date}',
  'parent.card.expiredAt': 'Expired {date}',
  'parent.card.until': 'Until {date}',
  'parent.card.addsPerExtend': 'Adds {lifetime} per extend',
  'parent.card.confirming': 'Confirming…',
  'parent.card.extendBy': 'Extend by {lifetime}',
  'parent.card.removeLink': 'Remove link',
  'parent.card.removeVideo': 'Remove video',
  'parent.card.removingVideo': 'Removing…',
  'parent.card.lifetimeLabel': 'Link lifetime',
  'parent.card.newLinkAria': 'New link lifetime in days',
  'parent.card.days': 'days',
  'parent.card.createAnother': 'Create another link',
  'parent.card.daysError': 'Choose between 1 and 365 days.',

  'parent.dash.heading': 'Approve a video. Share a private link.',
  'parent.dash.lead':
    'Paste a video link to approve it, then copy the private link and send it on. Whoever opens the link sees only the clip and the options you enable.',
  'parent.dash.addPasskeyWaiting': 'Waiting for passkey…',
  'parent.dash.addPasskey': 'Add passkey',
  'parent.dash.signingOut': 'Signing out…',
  'parent.dash.signOut': 'Sign out',
  'parent.dash.passkeyAdded': 'Another passkey was added to this parent account.',
  'parent.dash.approveHeading': 'New clip',
  'parent.dash.approveSub': 'Paste a YouTube, Instagram, or Facebook video link.',
  'parent.dash.videoLink': 'Video link',
  'parent.dash.videoPlaceholder': 'https://www.youtube.com/…, https://www.instagram.com/reel/… or https://www.facebook.com/reel/…',
  'parent.dash.moreSettings': 'More settings',
  'parent.dash.linkLifetime': 'Link lifetime',
  'parent.dash.expiryHint': 'Days until the private link expires. Default is 7.',
  'parent.dash.instagramNote':
    "Public Instagram posts are saved to ReelGate when approved. Only single public videos are supported; comments and high-quality WebM aren't available.",
  'parent.dash.facebookNote':
    "Public Facebook videos are saved to ReelGate when approved. Only single public videos are supported; comments and high-quality WebM aren't available.",
  'parent.dash.highQuality': 'High quality',
  'parent.dash.highQualityHint':
    'Allow 1440p/2160p on browsers that support WebM video. Falls back to 1080p.',
  'parent.dash.showDescription': 'Show description',
  'parent.dash.showDescriptionHint': 'Plain text from the video, with links removed.',
  'parent.dash.showComments': 'Show comments',
  'parent.dash.showCommentsHint': 'Loaded only when tapped. No links, images, or avatars.',
  'parent.dash.urlRequired': 'Paste a YouTube, Instagram, or Facebook link.',
  'parent.dash.daysError': 'Choose a lifetime between 1 and 365 days.',
  'parent.dash.approving': 'Approving…',
  'parent.dash.approveButton': 'Approve and create link',
  'parent.dash.passkeySummaryOne': '1 parent passkey registered',
  'parent.dash.passkeySummaryFew': '{count} parent passkeys registered',
  'parent.dash.passkeySummaryMany': '{count} parent passkeys registered',
  'parent.dash.accountNote':
    'Sessions stay signed in for 30 days; each management action asks for a fresh passkey confirmation.',
  'parent.dash.storageNote': 'Stored Instagram and Facebook media: {used} of {quota}.',
  'parent.dash.listHeading': 'Added clips',
  'parent.dash.videoCountOne': '1 added clip',
  'parent.dash.videoCountFew': '{count} added clips',
  'parent.dash.videoCountMany': '{count} added clips',
  'parent.dash.loading': 'Loading added clips…',
  'parent.dash.retry': 'Retry',
  'parent.dash.emptyHeading': 'No clips added yet.',
  'parent.dash.emptyCopy':
    'Paste a video link in the form above to create the first private link. The clip will appear here with its links and expiry dates.',

  'watch.tag': 'Private video link',
  'watch.opening': 'Opening your video…',
  'watch.removedHeading': 'Link removed.',
  'watch.inactiveHeading': "This link isn't active.",
  'watch.removedCopy':
    'This video is no longer available through this link. You can close this tab or ask a parent for a new link.',
  'watch.inactiveCopy': 'Ask a parent for a new link.',
  'watch.errorHeading': "Couldn't open this video.",
  'watch.tryAgain': 'Try again',
  'watch.commentsHeading': 'Comments',
  'watch.showComments': 'Show comments',
  'watch.loadingComments': 'Loading comments…',
  'watch.commentsUnavailable': "Comments aren't available right now.",
  'watch.commentsFailed': "Comments couldn't be loaded.",
  'watch.noComments': 'No comments to show.',
  'watch.footerLabel': 'Parent controls for this link',
  'watch.confirming': 'Confirming…',
  'watch.extendBy': 'Extend by {lifetime}',
  'watch.removeLink': 'Remove link',
  'watch.extendedUntil': 'Link extended until {date}.',

  'player.unsupported': "This browser can't play this video. Try a current browser on this device.",
  'player.interrupted': 'Playback was interrupted. Reload the page to try again.',
  'player.couldNotStart': 'Playback could not start. Reload the page to try again.',
  'player.tapPlay': 'Tap play to start the video.',
  'player.playAgain': 'Play again',
  'player.playVideo': 'Play video',
  'player.play': 'Play',
  'player.pause': 'Pause',
  'player.replay': 'Replay',
  'player.loadingVideo': 'Loading video',
  'player.seek': 'Seek',
  'player.seekAria': '{current} of {total}',
  'player.unmute': 'Unmute',
  'player.mute': 'Mute',
  'player.volume': 'Volume',
  'player.exitFullscreen': 'Exit fullscreen',
  'player.enterFullscreen': 'Enter fullscreen',
};

const pl: Record<string, string> = {
  'landing.note': 'Prywatne linki do filmów',
  'landing.kicker': 'Jeden prywatny link do filmu.',
  'landing.title': 'Udostępnij jeden film. Nic więcej.',
  'landing.copy':
    'Wklej link z YouTube, Instagrama lub Facebooka, zatwierdź film i wyślij prywatny link. Osoba, która go otworzy, zobaczy tylko ten film w prostym odtwarzaczu z pełnym ekranem — bez polecajek, wyszukiwania i linków do innych stron.',
  'landing.parentSignIn': 'Logowanie rodzica',

  'error.network': 'Nie udało się połączyć z ReelGate. Sprawdź połączenie i spróbuj ponownie.',
  'error.generic': 'Coś się nie udało. Spróbuj ponownie.',
  'error.passkeyCancelled': 'Anulowano potwierdzenie passkey.',
  'error.cancelled': 'Anulowano.',
  'error.invalid_url': 'Ten link nie prowadzi do filmu na YouTube, Instagramie ani Facebooku.',
  'error.invalid_request': 'Nieprawidłowe żądanie.',
  'error.internal': 'Coś się nie udało. Spróbuj ponownie.',
  'error.bad_origin': 'Niedozwolone źródło żądania.',
  'error.setup_complete': 'Konfiguracja rodzica jest już zakończona.',
  'error.invalid_setup_code': 'Nieprawidłowy kod konfiguracyjny.',
  'error.passkey_failed': 'Weryfikacja passkey nie powiodła się. Spróbuj ponownie.',
  'error.not_signed_in': 'Zaloguj się ponownie passkey rodzica.',
  'error.step_up_required': 'Potwierdź tę czynność passkey.',
  'error.challenge_expired': 'Żądanie passkey wygasło. Spróbuj ponownie.',
  'error.setup_required': 'Najpierw skonfiguruj pierwszy passkey rodzica.',
  'error.not_found': 'Nie znaleziono.',
  'error.link_revoked': 'Usuniętych linków nie można przedłużyć.',
  'error.link_unavailable': 'Ten link nie jest już aktywny.',
  'error.viewer_required': 'Otwórz ponownie swój prywatny link.',
  'error.session_required': 'Otwórz ponownie swój prywatny link.',
  'error.comments_disabled': 'Komentarze nie są włączone dla tego filmu.',
  'error.playback_unavailable': 'Odtwarzanie jest niedostępne. Odśwież stronę.',
  'error.invalid_mode': 'Odtwarzanie jest niedostępne. Odśwież stronę.',
  'error.hifi_not_allowed': 'Wysoka jakość nie jest włączona dla tego linku.',
  'error.track_not_found': 'Odtwarzanie jest niedostępne. Odśwież stronę.',
  'error.video_unavailable':
    'Tego filmu nie można zatwierdzić. Może być prywatny, ograniczony wiekowo lub zablokowany regionalnie.',
  'error.video_service_unavailable': 'Usługa wideo jest chwilowo niedostępna. Spróbuj ponownie.',
  'error.instagram_unavailable':
    'Ten post na Instagramie jest niedostępny. Można zatwierdzać tylko publiczne, pojedyncze filmy.',
  'error.instagram_unsupported':
    'Tego posta z Instagrama nie można zapisać. Obsługiwane są tylko pojedyncze publiczne filmy w formacie H.264/AAC MP4.',
  'error.facebook_unavailable':
    'Ten film z Facebooka jest niedostępny. Można zatwierdzać tylko publiczne, pojedyncze filmy.',
  'error.facebook_unsupported':
    'Tego filmu z Facebooka nie można zapisać. Obsługiwane są tylko pojedyncze publiczne filmy w formacie H.264/AAC MP4.',
  'error.media_too_large': 'Ten film jest za duży do zapisania.',
  'error.storage_full': 'Pamięć jest pełna. Najpierw usuń zatwierdzony film.',
  'error.request_failed': 'Coś się nie udało. Spróbuj ponownie.',

  'parent.pageTitle': 'ReelGate · Rodzic',
  'parent.setup.codeRequired': 'Wpisz kod konfiguracyjny z kontenera.',
  'parent.auth.title': 'Prywatne linki do filmów pod ochroną passkey.',
  'parent.auth.lead':
    'Wklej link do filmu, wybierz, jak długo ma działać link, i udostępnij go. Osoba, która go otworzy, zobaczy tylko zatwierdzony film — bez polecajek, wyszukiwania i linków na zewnątrz.',
  'parent.auth.step1': 'Wklej link z YouTube, Instagrama lub Facebooka.',
  'parent.auth.step2': 'Utwórz prywatny link i wyślij go dalej.',
  'parent.auth.step3': 'Przedłuż lub usuń go, kiedy tylko zmienisz zdanie.',
  'parent.setup.heading': 'Utwórz passkey rodzica',
  'parent.setup.copy':
    'Użyj blokady ekranu, odcisku palca lub menedżera haseł na tym urządzeniu. Passkey posłuży do logowania i potwierdzania każdej zmiany.',
  'parent.setup.codeLabel': 'Kod konfiguracyjny',
  'parent.setup.codePlaceholder': 'Kod z kontenera',
  'parent.setup.codeHintBefore': 'Znajdziesz go też w',
  'parent.setup.codeHintAfter': 'w kontenerze ReelGate.',
  'parent.setup.creating': 'Tworzenie passkey…',
  'parent.setup.create': 'Utwórz passkey rodzica',
  'parent.login.heading': 'Witaj ponownie.',
  'parent.login.lead':
    'Zaloguj się passkey rodzica na tym urządzeniu. Każde zatwierdzenie, przedłużenie i usunięcie wymaga świeżego potwierdzenia passkey.',
  'parent.login.cardHeading': 'Logowanie rodzica',
  'parent.login.cardCopy': 'Użyj passkey zapisanego na tym urządzeniu. Nic nie trzeba wpisywać.',
  'parent.login.waiting': 'Oczekiwanie na passkey…',
  'parent.login.button': 'Zaloguj się passkey',

  'parent.ticket.kicker': 'Prywatny link gotowy',
  'parent.ticket.copyLabel': 'Prywatny link',
  'parent.ticket.copy': 'Kopiuj link',
  'parent.ticket.copied': 'Skopiowano',
  'parent.ticket.note':
    'Aktywny do {date}. Każdy, kto ma ten link, może oglądać klip do czasu wygaśnięcia lub usunięcia. Możesz otworzyć go ponownie, klikając tytuł klipu na liście.',
  'parent.ticket.dismiss': 'Zamknij',

  'parent.card.approved': 'Zatwierdzono {date}',
  'parent.card.providerYoutube': 'YouTube',
  'parent.card.providerInstagram': 'Instagram',
  'parent.card.providerFacebook': 'Facebook',
  'parent.card.highQualityOn': 'Wysoka jakość włączona',
  'parent.card.highQualityOff': 'Wysoka jakość wyłączona',
  'parent.card.descriptionOn': 'Opis włączony',
  'parent.card.descriptionOff': 'Opis wyłączony',
  'parent.card.commentsOn': 'Komentarze włączone',
  'parent.card.commentsOff': 'Komentarze wyłączone',
  'parent.card.storedMedia': 'Zapisano {size}',
  'parent.card.active': 'Aktywny',
  'parent.card.expired': 'Wygasł',
  'parent.card.removed': 'Usunięty',
  'parent.card.removedAt': 'Usunięto {date}',
  'parent.card.expiredAt': 'Wygasł {date}',
  'parent.card.until': 'Do {date}',
  'parent.card.addsPerExtend': 'Każde przedłużenie dodaje {lifetime}',
  'parent.card.confirming': 'Potwierdzanie…',
  'parent.card.extendBy': 'Przedłuż o {lifetime}',
  'parent.card.removeLink': 'Usuń link',
  'parent.card.removeVideo': 'Usuń film',
  'parent.card.removingVideo': 'Usuwanie…',
  'parent.card.lifetimeLabel': 'Czas działania linku',
  'parent.card.newLinkAria': 'Nowy czas działania linku w dniach',
  'parent.card.days': 'dni',
  'parent.card.createAnother': 'Utwórz kolejny link',
  'parent.card.daysError': 'Wybierz od 1 do 365 dni.',

  'parent.dash.heading': 'Zatwierdź film. Udostępnij prywatny link.',
  'parent.dash.lead':
    'Wklej link do filmu, zatwierdź go, a potem skopiuj prywatny link i wyślij dalej. Osoba, która go otworzy, zobaczy tylko klip i opcje, które włączysz.',
  'parent.dash.addPasskeyWaiting': 'Oczekiwanie na passkey…',
  'parent.dash.addPasskey': 'Dodaj passkey',
  'parent.dash.signingOut': 'Wylogowywanie…',
  'parent.dash.signOut': 'Wyloguj',
  'parent.dash.passkeyAdded': 'Dodano kolejny passkey do tego konta rodzica.',
  'parent.dash.approveHeading': 'Nowy klip',
  'parent.dash.approveSub': 'Wklej link do filmu z YouTube, Instagrama lub Facebooka.',
  'parent.dash.videoLink': 'Link do filmu',
  'parent.dash.videoPlaceholder': 'https://www.youtube.com/…, https://www.instagram.com/reel/… lub https://www.facebook.com/reel/…',
  'parent.dash.moreSettings': 'Więcej ustawień',
  'parent.dash.linkLifetime': 'Czas działania linku',
  'parent.dash.expiryHint': 'Liczba dni do wygaśnięcia prywatnego linku. Domyślnie 7.',
  'parent.dash.instagramNote':
    'Publiczne posty z Instagrama są zapisywane w ReelGate w chwili zatwierdzenia. Obsługiwane są tylko pojedyncze publiczne filmy; komentarze i wysoka jakość WebM nie są dostępne.',
  'parent.dash.facebookNote':
    'Publiczne filmy z Facebooka są zapisywane w ReelGate w chwili zatwierdzenia. Obsługiwane są tylko pojedyncze publiczne filmy; komentarze i wysoka jakość WebM nie są dostępne.',
  'parent.dash.highQuality': 'Wysoka jakość',
  'parent.dash.highQualityHint':
    'Zezwól na 1440p/2160p w przeglądarkach obsługujących WebM. W przeciwnym razie 1080p.',
  'parent.dash.showDescription': 'Pokaż opis',
  'parent.dash.showDescriptionHint': 'Zwykły tekst z filmu, bez linków.',
  'parent.dash.showComments': 'Pokaż komentarze',
  'parent.dash.showCommentsHint': 'Wczytywane dopiero po kliknięciu. Bez linków, obrazków i awatarów.',
  'parent.dash.urlRequired': 'Wklej link z YouTube, Instagrama lub Facebooka.',
  'parent.dash.daysError': 'Wybierz czas od 1 do 365 dni.',
  'parent.dash.approving': 'Zatwierdzanie…',
  'parent.dash.approveButton': 'Zatwierdź i utwórz link',
  'parent.dash.passkeySummaryOne': 'Zarejestrowano 1 klucz passkey rodzica',
  'parent.dash.passkeySummaryFew': 'Zarejestrowano {count} klucze passkey rodzica',
  'parent.dash.passkeySummaryMany': 'Zarejestrowano {count} kluczy passkey rodzica',
  'parent.dash.accountNote':
    'Sesje pozostają zalogowane przez 30 dni; każda czynność zarządzania prosi o świeże potwierdzenie passkey.',
  'parent.dash.storageNote': 'Zapisane media z Instagrama i Facebooka: {used} z {quota}.',
  'parent.dash.listHeading': 'Dodane klipy',
  'parent.dash.videoCountOne': '1 dodany klip',
  'parent.dash.videoCountFew': '{count} dodane klipy',
  'parent.dash.videoCountMany': '{count} dodanych klipów',
  'parent.dash.loading': 'Wczytywanie dodanych klipów…',
  'parent.dash.retry': 'Spróbuj ponownie',
  'parent.dash.emptyHeading': 'Nie dodano jeszcze żadnych klipów.',
  'parent.dash.emptyCopy':
    'Wklej link do filmu w formularzu powyżej, aby utworzyć pierwszy prywatny link. Klip pojawi się tutaj ze swoimi linkami i datami wygaśnięcia.',

  'watch.tag': 'Prywatny link do filmu',
  'watch.opening': 'Otwieranie filmu…',
  'watch.removedHeading': 'Link usunięty.',
  'watch.inactiveHeading': 'Ten link nie jest aktywny.',
  'watch.removedCopy':
    'Ten film nie jest już dostępny pod tym linkiem. Możesz zamknąć kartę lub poprosić rodzica o nowy link.',
  'watch.inactiveCopy': 'Poproś rodzica o nowy link.',
  'watch.errorHeading': 'Nie udało się otworzyć filmu.',
  'watch.tryAgain': 'Spróbuj ponownie',
  'watch.commentsHeading': 'Komentarze',
  'watch.showComments': 'Pokaż komentarze',
  'watch.loadingComments': 'Wczytywanie komentarzy…',
  'watch.commentsUnavailable': 'Komentarze są chwilowo niedostępne.',
  'watch.commentsFailed': 'Nie udało się wczytać komentarzy.',
  'watch.noComments': 'Brak komentarzy do wyświetlenia.',
  'watch.footerLabel': 'Sterowanie rodzica dla tego linku',
  'watch.confirming': 'Potwierdzanie…',
  'watch.extendBy': 'Przedłuż o {lifetime}',
  'watch.removeLink': 'Usuń link',
  'watch.extendedUntil': 'Link przedłużony do {date}.',

  'player.unsupported': 'Ta przeglądarka nie może odtworzyć tego filmu. Użyj aktualnej przeglądarki.',
  'player.interrupted': 'Odtwarzanie zostało przerwane. Odśwież stronę i spróbuj ponownie.',
  'player.couldNotStart': 'Nie udało się rozpocząć odtwarzania. Odśwież stronę i spróbuj ponownie.',
  'player.tapPlay': 'Dotknij Odtwórz, aby rozpocząć.',
  'player.playAgain': 'Odtwórz ponownie',
  'player.playVideo': 'Odtwórz film',
  'player.play': 'Odtwórz',
  'player.pause': 'Wstrzymaj',
  'player.replay': 'Odtwórz ponownie',
  'player.loadingVideo': 'Wczytywanie filmu',
  'player.seek': 'Przewiń',
  'player.seekAria': '{current} z {total}',
  'player.unmute': 'Wyłącz wyciszenie',
  'player.mute': 'Wycisz',
  'player.volume': 'Głośność',
  'player.exitFullscreen': 'Zamknij pełny ekran',
  'player.enterFullscreen': 'Pełny ekran',
};

const dictionaries: Record<Locale, Record<string, string>> = { en, pl };

export function t(key: string, vars?: Record<string, string | number>): string {
  const dictionary = dictionaries[locale];
  let template = dictionary[key] ?? en[key] ?? key;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      template = template.split(`{${name}}`).join(String(value));
    }
  }
  return template;
}

export function plural(count: number, forms: { one: string; few: string; many: string }): string {
  if (locale === 'pl') {
    const rule = new Intl.PluralRules('pl-PL').select(count);
    if (rule === 'one') return forms.one.split('{count}').join(String(count));
    if (rule === 'few') return forms.few.split('{count}').join(String(count));
    return forms.many.split('{count}').join(String(count));
  }
  const template = count === 1 ? forms.one : forms.many;
  return template.split('{count}').join(String(count));
}

export function errorMessageForCode(code: string): string | null {
  const dictionary = dictionaries[locale];
  const key = `error.${code}`;
  return dictionary[key] ?? en[key] ?? null;
}
