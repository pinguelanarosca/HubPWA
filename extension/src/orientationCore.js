(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.HubPWAOrientationCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var PG_PATTERNS = [
    /pgsoft/i,
    /pg-?nmga/i,
    /pg-?games?/i,
    /pocket\s*games\s*soft/i,
    /(?:^|[./?&=_-])pg(?:soft)?(?:[./?&=_-]|$)/i,
    /\/pg[-_/]/i,
    /m\.pg[-.]/i,
    /fortune\s*(?:tiger|ox|rabbit|mouse|dragon)/i,
    /mahjong\s*ways/i,
    /wild\s*bandito/i,
    /ganesha\s*gold/i,
    /dragon\s*hatch/i,
  ];

  var OTHER_PROVIDERS = [
    { name: 'pragmatic', patterns: [/pragmatic/i, /ppgames/i, /gs2c/i, /pragmaticplay/i] },
    { name: 'evolution', patterns: [/evolution/i, /evo-?games/i, /livecasino/i] },
    { name: 'spribe', patterns: [/spribe/i, /aviator/i] },
    { name: 'jili', patterns: [/jili/i, /jiligames/i] },
    { name: 'tada', patterns: [/tadagaming/i, /tada/i] },
    { name: 'habanero', patterns: [/habanero/i] },
    { name: 'hacksaw', patterns: [/hacksaw/i] },
  ];

  function detectProviderFamily(url, title, iframeUrls) {
    var corpus = [
      typeof url === 'string' ? url : '',
      typeof title === 'string' ? title : '',
    ];
    if (Array.isArray(iframeUrls)) {
      for (var i = 0; i < iframeUrls.length; i++) {
        if (typeof iframeUrls[i] === 'string') {
          corpus.push(iframeUrls[i]);
        }
      }
    }
    var joined = corpus.join(' ').trim();
    if (!joined) return 'none';

    for (var p = 0; p < PG_PATTERNS.length; p++) {
      if (PG_PATTERNS[p].test(joined)) {
        return 'pg';
      }
    }

    for (var o = 0; o < OTHER_PROVIDERS.length; o++) {
      var prov = OTHER_PROVIDERS[o];
      for (var k = 0; k < prov.patterns.length; k++) {
        if (prov.patterns[k].test(joined)) {
          return prov.name;
        }
      }
    }

    if (Array.isArray(iframeUrls) && iframeUrls.length > 0) {
      return 'other_game';
    }
    return 'lobby';
  }

  function computeWindowBoundsForMode(mode, orientationConfig) {
    var cfg = orientationConfig || {};
    var portrait = cfg.portraitSize || { width: 539, height: 993 };
    var landscape = cfg.landscapeSize || { width: 1180, height: 760 };
    if (mode === 'portrait') {
      return { width: Number(portrait.width) || 539, height: Number(portrait.height) || 993 };
    }
    if (mode === 'landscape') {
      return { width: Number(landscape.width) || 1180, height: Number(landscape.height) || 760 };
    }
    return null;
  }

  function OrientationTabStateMachine(initialConfig) {
    this.tabs = Object.create(null);
    this.config = Object.assign(
      {
        defaultMode: 'normal',
        touchEmulation: true,
        resizeWindow: true,
        autoDetectPG: true,
        portraitSize: { width: 539, height: 993 },
        landscapeSize: { width: 1180, height: 760 },
      },
      initialConfig || {}
    );
  }

  OrientationTabStateMachine.prototype.updateConfig = function (nextConfig) {
    if (!nextConfig || typeof nextConfig !== 'object') return;
    this.config = Object.assign({}, this.config, nextConfig);
  };

  OrientationTabStateMachine.prototype.getTabState = function (tabId) {
    var key = String(tabId || 'default');
    if (!this.tabs[key]) {
      var initMode = this.config.defaultMode || 'normal';
      this.tabs[key] = {
        tabId: key,
        userPreferredMode: initMode,
        effectiveMode: initMode,
        touchEmulation: Boolean(this.config.touchEmulation),
        autoRestoredForPG: false,
        previousModeBeforePG: null,
        providerFamily: 'lobby',
      };
    }
    return Object.assign({}, this.tabs[key]);
  };

  OrientationTabStateMachine.prototype.setTabMode = function (tabId, mode, touchEmulation) {
    var key = String(tabId || 'default');
    var current = this.getTabState(key);
    var validMode = mode === 'portrait' || mode === 'landscape' ? mode : 'normal';
    var nextTouch = typeof touchEmulation === 'boolean' ? touchEmulation : current.touchEmulation;
    this.tabs[key] = {
      tabId: key,
      userPreferredMode: validMode,
      effectiveMode: validMode,
      touchEmulation: nextTouch,
      autoRestoredForPG: false,
      previousModeBeforePG: null,
      providerFamily: current.providerFamily,
    };
    return Object.assign({}, this.tabs[key]);
  };

  OrientationTabStateMachine.prototype.setTabTouchEmulation = function (tabId, enabled) {
    var key = String(tabId || 'default');
    var current = this.getTabState(key);
    this.tabs[key] = Object.assign({}, current, { touchEmulation: Boolean(enabled) });
    return Object.assign({}, this.tabs[key]);
  };

  OrientationTabStateMachine.prototype.evaluateNavigation = function (tabId, context) {
    var key = String(tabId || 'default');
    var current = this.getTabState(key);
    var ctx = context || {};
    var provider = detectProviderFamily(ctx.url, ctx.title, ctx.iframeUrls);
    var autoPG = this.config.autoDetectPG !== false;

    var nextState = Object.assign({}, current, { providerFamily: provider });

    if (autoPG && provider === 'pg') {
      if (current.effectiveMode !== 'normal') {
        nextState.previousModeBeforePG = current.effectiveMode;
        nextState.effectiveMode = 'normal';
        nextState.autoRestoredForPG = true;
      }
    } else if (
      current.autoRestoredForPG &&
      current.previousModeBeforePG &&
      provider !== 'pg'
    ) {
      nextState.effectiveMode = current.previousModeBeforePG;
      nextState.userPreferredMode = current.previousModeBeforePG;
      nextState.previousModeBeforePG = null;
      nextState.autoRestoredForPG = false;
    }

    this.tabs[key] = nextState;
    return {
      state: Object.assign({}, nextState),
      changed:
        nextState.effectiveMode !== current.effectiveMode ||
        nextState.autoRestoredForPG !== current.autoRestoredForPG,
      targetBounds: this.config.resizeWindow
        ? computeWindowBoundsForMode(nextState.effectiveMode, this.config)
        : null,
    };
  };

  OrientationTabStateMachine.prototype.removeTab = function (tabId) {
    delete this.tabs[String(tabId || 'default')];
  };

  return {
    detectProviderFamily: detectProviderFamily,
    computeWindowBoundsForMode: computeWindowBoundsForMode,
    OrientationTabStateMachine: OrientationTabStateMachine,
  };
});
