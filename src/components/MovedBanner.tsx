/** The app's home is https://app.dontwasteit.net. dontwasteit.net (and www) is being freed up for a
 *  separate website, and the old dontwasteit.pages.dev address keeps working too. Installed copies,
 *  sign-ins and push alerts belong to the address they were set up on, so these old addresses keep
 *  serving the app but show this banner so people move over.
 *  Branch previews (<branch>.dontwasteit.pages.dev) don't show it. */
const OLD_HOSTS = ['dontwasteit.pages.dev', 'dontwasteit.net', 'www.dontwasteit.net']
const NEW_ORIGIN = 'https://app.dontwasteit.net'

export default function MovedBanner() {
  if (!OLD_HOSTS.includes(window.location.hostname)) return null
  const href = NEW_ORIGIN + window.location.pathname + window.location.search
  return (
    <a className="moved-banner" href={href}>
      <strong>We moved to app.dontwasteit.net</strong>
      <span>Tap here to open it. Sign in there once, turn alerts back on in Profile, and add it to your home screen in place of this one.</span>
    </a>
  )
}
