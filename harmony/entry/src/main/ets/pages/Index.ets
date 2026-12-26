import { webview } from '@kit.ArkWeb';
import { picker } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';

// A stable origin keeps IndexedDB and the PDF.js module worker on the same site.
// No server is needed. Only the files produced by Vite may be served here.
const ORIGIN = 'https://zotink.invalid/';
const MIME: Record<string, string> = {
  'html': 'text/html',
  'js': 'text/javascript',
  'mjs': 'text/javascript',
  'css': 'text/css',
  'woff': 'font/woff',
  'woff2': 'font/woff2',
  'ttf': 'font/ttf',
  'webmanifest': 'application/manifest+json'
};

@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController();

  onBackPress(): boolean {
    try {
      if (this.controller.accessBackward()) {
        this.controller.backward();
        return true;
      }
    } catch (err) {
      console.warn('ZotInk web controller is not ready');
    }
    return false;
  }

  private localAsset(url: string): WebResourceResponse | null {
    if (!url.startsWith(ORIGIN)) {
      return null;
    }
    const path = url.slice(ORIGIN.length).split(/[?#]/)[0] || 'index.html';
    const type = MIME[path.slice(path.lastIndexOf('.') + 1)];
    const response = new WebResourceResponse();
    if (!type || !(path === 'index.html' || path === 'manifest.webmanifest' ||
      /^assets\/[A-Za-z0-9_.-]+$/.test(path))) {
      response.setResponseCode(404);
      response.setReasonMessage('Not Found');
      response.setResponseMimeType('text/plain');
      response.setResponseData('Not Found');
      return response;
    }
    response.setResponseCode(200);
    response.setReasonMessage('OK');
    response.setResponseMimeType(type);
    response.setResponseEncoding('UTF-8');
    response.setResponseHeader([{ headerKey: 'Cache-Control', headerValue: 'no-store' }]);
    response.setResponseData($rawfile('www/' + path));
    return response;
  }

  private async chooseFile(event: OnShowFileSelectorEvent): Promise<void> {
    let uris: string[] = [];
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const dialog = new picker.DocumentViewPicker(context);
      const options = new picker.DocumentSelectOptions();
      options.maxSelectNumber = 1;
      const accept = event.fileSelector.getAcceptType().join(',').toLowerCase();
      options.fileSuffixFilters = accept.includes('json') ? ['.json'] : ['.pdf'];
      uris = await dialog.select(options);
    } catch (err) {
      console.warn('ZotInk document selection cancelled or failed');
    }
    event.result.handleFileList(uris);
  }

  build() {
    Column() {
      Web({ src: ORIGIN + 'index.html', controller: this.controller })
        .width('100%')
        .height('100%')
        .javaScriptAccess(true)
        .domStorageAccess(true)
        .databaseAccess(true)
        .zoomAccess(false)
        .onOverrideUrlLoading((request) => !request.getRequestUrl().startsWith(ORIGIN))
        // API 20 documents null as pass-through, but omits it from the callback type.
        .onInterceptRequest((event) => this.localAsset(event.request.getRequestUrl()) as WebResourceResponse)
        .onShowFileSelector((event) => {
          this.chooseFile(event);
          return true;
        })
    }
  }
}
