; Extra settings for oneroof's Windows installer (electron-builder includes this file).

!macro customHeader
  ; Tell Windows this installer handles screen scaling itself. Without it,
  ; on a 125% or 150% screen Windows enlarges the finished window like a photo,
  ; which blurs the text and the side picture. With it, text is drawn sharp at
  ; the real size and the double-resolution pictures are shown in full detail.
  ManifestDPIAware true
!macroend

!macro customWelcomePage
  ; The first page: Jennifer's painting on the left, a short hello on the right
  !define MUI_WELCOMEPAGE_TITLE "Welcome to oneroof"
  !define MUI_WELCOMEPAGE_TEXT "oneroof puts your projects online from one canvas: your code on GitHub, your website on Vercel and your backend on Render.$\r$\n$\r$\nThis will install oneroof ${VERSION} on your computer.$\r$\n$\r$\nClick Next to continue."
  !insertmacro MUI_PAGE_WELCOME
!macroend
