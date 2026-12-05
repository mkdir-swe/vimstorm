// The offscreen page's side of the preview's diagrams (mermaid/webkit.rs): `vsMermaid(source,
// theme, scale)` renders one fence with the mermaid.js loaded before this script and answers a
// JSON string: {ok: true, svg, png (base64, or null), w, h} or {ok: false, error}.
(() => {
  let n = 0;
  let themed = "";

  function setTheme(theme) {
    if (theme === themed) return;
    const t = JSON.parse(theme);
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      // labels as SVG text: an SVG with HTML in it (foreignObject) can't go through a canvas
      htmlLabels: false,
      theme: "base",
      darkMode: true,
      fontFamily: t.font,
      themeVariables: t.vars,
    });
    themed = theme;
  }

  // Its natural size: the viewBox (mermaid's own width is "100%" with a max-width)
  function sized(svg) {
    const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
    const root = doc.documentElement;
    const vb = (root.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
    let w = vb.length === 4 ? vb[2] : parseFloat(root.getAttribute("width"));
    let h = vb.length === 4 ? vb[3] : parseFloat(root.getAttribute("height"));
    if (!(w > 0 && h > 0)) throw new Error("the diagram has no size");
    w = Math.ceil(w);
    h = Math.ceil(h);
    root.setAttribute("width", String(w));
    root.setAttribute("height", String(h));
    root.style.removeProperty("max-width");
    return { svg: new XMLSerializer().serializeToString(root), w, h };
  }

  // The SVG as WebKit draws it, on the preview's background, `scale` pixels per point
  function raster(svg, w, h, scale, background) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        try {
          const c = document.createElement("canvas");
          c.width = Math.round(w * scale);
          c.height = Math.round(h * scale);
          const g = c.getContext("2d");
          g.fillStyle = background;
          g.fillRect(0, 0, c.width, c.height);
          g.drawImage(img, 0, 0, c.width, c.height);
          resolve(c.toDataURL("image/png").split(",")[1]);
        } catch (e) {
          reject(e);
        }
      };
      img.onerror = () => reject(new Error("the SVG did not load"));
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    });
  }

  window.vsMermaid = async (source, theme, scale) => {
    try {
      setTheme(theme);
      n += 1;
      const out = await mermaid.render("vs-mermaid-" + n, source);
      const { svg, w, h } = sized(out.svg);
      let png = null;
      try {
        png = await raster(svg, w, h, scale, JSON.parse(theme).background);
      } catch (_) {
        // (drawn from the SVG instead)
      }
      return JSON.stringify({ ok: true, svg, png, w, h });
    } catch (e) {
      const error = String((e && (e.message || e.str)) || e).trim();
      return JSON.stringify({ ok: false, error: error || "mermaid could not draw it" });
    }
  };
})();
