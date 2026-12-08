/* Minimal Code 128 (subset B) SVG generator for tube labels. Bars are listed as run widths: bar,space,bar,... */
(function (global) {
  'use strict';
  var W = ["212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213", "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132", "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211", "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313", "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331", "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111", "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214", "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111", "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141", "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141", "114131", "311141", "411131", "211412", "211214", "211232"];
  var STOP = '2331112';
  function encode(text) {
    var s = String(text);
    var values = [104];
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 32 || c > 126) throw new Error('Code128: unsupported character');
      values.push(c - 32);
    }
    var sum = values[0];
    for (var j = 1; j < values.length; j++) sum += values[j] * j;
    values.push(sum % 103);
    return values.map(function (v) { return W[v]; }).join('') + STOP;
  }
  // Returns an SVG string; quiet zone of 10 modules on each side.
  function svg(text, opts) {
    opts = opts || {};
    var module = opts.module || 2, height = opts.height || 48, quiet = 10;
    var runs = encode(text), x = quiet * module, bars = '';
    for (var i = 0; i < runs.length; i++) {
      var w = Number(runs[i]) * module;
      if (i % 2 === 0) bars += '<rect x="' + x + '" y="0" width="' + w + '" height="' + height + '"/>';
      x += w;
    }
    var total = x + quiet * module;
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + total + ' ' + height + '" width="' + total + '" height="' + height + '" fill="#000" shape-rendering="crispEdges">' + bars + '</svg>';
  }
  var api = { encode: encode, svg: svg };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.Code128 = api;
})(typeof window !== 'undefined' ? window : globalThis);
