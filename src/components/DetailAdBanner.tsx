import React from 'react';

// Adsterra 320x50 banner. It runs inside a sandboxed iframe so the ad script
// cannot read app data or navigate the app away.
const AD_HTML = `<!doctype html><html><head><meta name="viewport" content="width=320">
<style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}</style></head><body>
<script>
  atOptions = { 'key' : '7b45f92d42f9bde2a9707ad9e46e6684', 'format' : 'iframe', 'height' : 50, 'width' : 320, 'params' : {} };
</script>
<script data-cfasync="false" src="https://bancadeltempoidea.org/22/7b45f92d42f9bde2a9707ad9e46e6684"></script>
</body></html>`;

export const DetailAdBanner: React.FC<{ seed: string }> = ({ seed }) => (
  <div className="mt-3 flex flex-col items-center shrink-0">
    <span className="mb-1 text-[9px] font-bold uppercase tracking-widest text-white/50">Ad</span>
    {/* key: every title gets a fresh ad request */}
    <iframe
      key={seed}
      title="Advertisement"
      srcDoc={AD_HTML}
      width={320}
      height={50}
      scrolling="no"
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
      style={{ border: 0, width: 320, height: 50 }}
    />
  </div>
);
