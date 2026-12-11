(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.HubPWAAntiPopupCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var GAME_IFRAME_REGEX = /(?:pgsoft|pg-?nmga|pragmatic|ppgames|evolution|spribe|jili|habanero|hacksaw|tadagaming|softswiss|bgaming|netent|playngo|slot|casino|game-?frame|launch-?game|play-?game)/i;

  var PROTECTED_KEYWORDS_REGEX = /(?:login|log\s*in|entrar|acesse sua conta|sign\s*in|sign\s*up|cadastr|registr|criar\s*conta|create\s*account|dep[oó]sit|recharge|recarreg|pix|saque|sacar|withdraw|cash\s*out|confirmar|confirma[cç][aã]o|are\s*you\s*sure|tem\s*certeza|two-factor|2fa|verific|kyc|autentica|alterar\s*senha|forgot\s*password|esqueci\s*a?\s*senha|carteira|wallet|checkout|pagamento|payment)/i;

  var PROMO_AD_KEYWORDS_REGEX = /(?:an[uú]ncio|promo[cç][aã]o|b[oô]nus\s*(?:de\s*boas|gr[aá]tis|di[aá]rio)|baixe\s*o?\s*app|download\s*app|instale\s*o?\s*app|telegram|whatsapp|grupo\s*vip|vip\s*club|roleta|lucky\s*wheel|check-?in|resgatar\s*agora|convide|indique\s*e\s*ganhe|ganhe\s*r\$|jackpot\s*banner|popup-?ad|promo-?modal|notice-?modal|welcome-?banner)/i;

  function safeLower(val) {
    return typeof val === 'string' ? val.toLowerCase() : '';
  }

  function normalizeDomain(hostOrUrl) {
    var raw = safeLower(hostOrUrl).trim();
    if (!raw) return '';
    try {
      var parsed = new URL(raw.indexOf('http') === 0 ? raw : 'https://' + raw);
      return parsed.hostname.replace(/^www\./, '');
    } catch (_err) {
      return raw.replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0] || '';
    }
  }

  function buildCorpus(desc) {
    if (!desc || typeof desc !== 'object') return '';
    return [
      desc.id || '',
      desc.className || '',
      desc.text || '',
      desc.ariaLabel || '',
      desc.role || '',
      desc.iframeSrc || '',
      desc.title || '',
    ]
      .join(' ')
      .trim();
  }

  /**
   * Protects game iframes, interactive forms, auth/login/register, deposit/withdraw,
   * and legitimate confirmation dialogs from ever being blocked.
   */
  function shouldProtectElement(desc, config) {
    if (!desc || typeof desc !== 'object') return false;
    var anti = (config && (config.antipopup || config)) || {};
    var tag = safeLower(desc.tagName);
    var corpus = buildCorpus(desc);

    // 1. Protect HubPWA's own injected UI
    if (
      desc.isHubPwaElement ||
      safeLower(desc.id).indexOf('hubpwa-') === 0 ||
      safeLower(desc.className).indexOf('hubpwa-') !== -1
    ) {
      return true;
    }

    // 2. Never interfere with game iframes or containers wrapping a game iframe
    if (anti.preserveGameIframes !== false) {
      if (tag === 'iframe') {
        if (desc.isGameIframe || GAME_IFRAME_REGEX.test(desc.iframeSrc || '') || GAME_IFRAME_REGEX.test(corpus)) {
          return true;
        }
        // Any sufficiently large iframe (e.g. embedded game canvas) is protected by default
        if (Number(desc.width) >= 280 && Number(desc.height) >= 220) {
          return true;
        }
      }
      if (desc.containsGameIframe || desc.isInsideGameIframe) {
        return true;
      }
    }

    // 3. Protect forms, auth, login, registration, deposit, withdrawal, and legitimate confirmations
    if (anti.preserveLegitimateModals !== false) {
      if (
        desc.hasForm ||
        desc.hasPasswordInput ||
        desc.hasSensitiveInputs ||
        Number(desc.inputCount) > 0 ||
        tag === 'form' ||
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select'
      ) {
        return true;
      }

      if (PROTECTED_KEYWORDS_REGEX.test(corpus)) {
        return true;
      }
    }

    return false;
  }

  function detectFrameworkFamily(desc) {
    var cls = safeLower(desc && desc.className);
    var tag = safeLower(desc && desc.tagName);
    var id = safeLower(desc && desc.id);
    var combined = cls + ' ' + tag + ' ' + id;

    if (/(?:^|\s)van-(?:popup|overlay|dialog|notify|toast)/.test(combined)) {
      return 'vant';
    }
    if (
      /(?:^|\s)(?:v-dialog|v-overlay|el-dialog|el-overlay|q-dialog|ant-modal|n-modal)/.test(combined) ||
      Boolean(desc && desc.hasVueAttr)
    ) {
      return 'vue';
    }
    if (tag.indexOf('ion-') === 0 || /(?:^|\s)ion-(?:modal|alert|backdrop|popover)/.test(combined)) {
      return 'ionic';
    }
    return 'generic';
  }

  function isDomainPaused(domain, config) {
    var anti = (config && (config.antipopup || config)) || {};
    if (anti.enabled === false || anti.paused === true) return true;
    var norm = normalizeDomain(domain);
    if (!norm || !Array.isArray(anti.pausedDomains)) return false;
    for (var i = 0; i < anti.pausedDomains.length; i++) {
      if (normalizeDomain(anti.pausedDomains[i]) === norm) return true;
    }
    return false;
  }

  function matchesDomainRule(desc, domain, config) {
    var anti = (config && (config.antipopup || config)) || {};
    var rules = Array.isArray(anti.domainRules) ? anti.domainRules : [];
    var normDomain = normalizeDomain(domain);
    for (var i = 0; i < rules.length; i++) {
      var rule = rules[i];
      if (!rule || rule.enabled === false) continue;
      if (normalizeDomain(rule.domain) !== normDomain) continue;
      if (typeof desc.matchedRuleId === 'string' && desc.matchedRuleId === rule.id) {
        return rule;
      }
      if (Array.isArray(desc.matchedSelectors) && desc.matchedSelectors.indexOf(rule.selector) !== -1) {
        return rule;
      }
      if (desc.selector && desc.selector === rule.selector) {
        return rule;
      }
    }
    return null;
  }

  /**
   * Decides whether a candidate DOM element should be selectively blocked.
   */
  function classifyPopupCandidate(desc, domain, config) {
    if (!desc || typeof desc !== 'object') {
      return { block: false, reason: 'invalid', framework: 'none', removeAssociatedBackdrop: false };
    }

    if (isDomainPaused(domain, config)) {
      return { block: false, reason: 'paused', framework: 'none', removeAssociatedBackdrop: false };
    }

    if (shouldProtectElement(desc, config)) {
      return { block: false, reason: 'protected', framework: 'protected', removeAssociatedBackdrop: false };
    }

    var anti = (config && (config.antipopup || config)) || {};
    var fwFlags = anti.blockFrameworks || { vant: true, vue: true, ionic: true, genericOverlays: true };

    var matchedRule = matchesDomainRule(desc, domain, config);
    if (matchedRule) {
      return {
        block: true,
        reason: 'rule:' + (matchedRule.label || matchedRule.selector),
        framework: 'rule',
        removeAssociatedBackdrop: true,
        ruleId: matchedRule.id,
      };
    }

    var framework = detectFrameworkFamily(desc);
    var corpus = buildCorpus(desc);
    var isOverlayOrFixed =
      Boolean(desc.isFixedOrSticky) ||
      Number(desc.zIndex) >= 200 ||
      Boolean(desc.isBackdrop) ||
      /(?:overlay|backdrop|modal|popup|dialog|banner)/i.test(desc.className || '');

    if (!isOverlayOrFixed && framework === 'generic') {
      return { block: false, reason: 'not-overlay', framework: 'generic', removeAssociatedBackdrop: false };
    }

    if (framework === 'vant' && fwFlags.vant !== false) {
      // Block Vant promo/ad popups or orphan Vant overlays
      if (desc.isBackdrop || PROMO_AD_KEYWORDS_REGEX.test(corpus) || desc.hasImageBanner || desc.hasCloseButton) {
        return {
          block: true,
          reason: 'vant-ad-popup',
          framework: 'vant',
          removeAssociatedBackdrop: true,
        };
      }
    }

    if (framework === 'vue' && fwFlags.vue !== false) {
      if (desc.isBackdrop || PROMO_AD_KEYWORDS_REGEX.test(corpus) || desc.hasImageBanner || desc.hasCloseButton) {
        return {
          block: true,
          reason: 'vue-ad-popup',
          framework: 'vue',
          removeAssociatedBackdrop: true,
        };
      }
    }

    if (framework === 'ionic' && fwFlags.ionic !== false) {
      if (desc.isBackdrop || PROMO_AD_KEYWORDS_REGEX.test(corpus) || desc.hasImageBanner || desc.hasCloseButton) {
        return {
          block: true,
          reason: 'ionic-ad-popup',
          framework: 'ionic',
          removeAssociatedBackdrop: true,
        };
      }
    }

    if (fwFlags.genericOverlays !== false && isOverlayOrFixed) {
      if (PROMO_AD_KEYWORDS_REGEX.test(corpus) || (desc.hasImageBanner && desc.hasCloseButton && Number(desc.zIndex) >= 500)) {
        return {
          block: true,
          reason: 'generic-promo-overlay',
          framework: 'generic',
          removeAssociatedBackdrop: true,
        };
      }
    }

    return { block: false, reason: 'allowed', framework: framework, removeAssociatedBackdrop: false };
  }

  function buildCssSelectorForElement(info) {
    if (!info || typeof info !== 'object') return '';
    if (info.id && /^[a-zA-Z][\w-]*$/.test(info.id)) {
      return '#' + info.id;
    }
    var tag = safeLower(info.tagName) || 'div';
    var rawClasses = typeof info.className === 'string' ? info.className.trim().split(/\s+/) : [];
    var safeClasses = [];
    for (var i = 0; i < rawClasses.length && safeClasses.length < 3; i++) {
      var cls = rawClasses[i];
      if (cls && /^[a-zA-Z_-][\w-]*$/.test(cls) && cls.indexOf('hubpwa-') !== 0) {
        safeClasses.push('.' + cls);
      }
    }
    if (safeClasses.length > 0) {
      return tag + safeClasses.join('');
    }
    return tag;
  }

  function createUndoStack(maxItems) {
    var limit = typeof maxItems === 'number' && maxItems > 0 ? maxItems : 30;
    var items = [];
    return {
      push: function (entry) {
        if (!entry) return;
        items.unshift(entry);
        if (items.length > limit) items.length = limit;
      },
      pop: function () {
        return items.shift() || null;
      },
      popById: function (id) {
        for (var i = 0; i < items.length; i++) {
          if (items[i].id === id) {
            var found = items[i];
            items.splice(i, 1);
            return found;
          }
        }
        return null;
      },
      list: function () {
        return items.slice();
      },
      clear: function () {
        items = [];
      },
      size: function () {
        return items.length;
      },
    };
  }

  return {
    normalizeDomain: normalizeDomain,
    shouldProtectElement: shouldProtectElement,
    detectFrameworkFamily: detectFrameworkFamily,
    isDomainPaused: isDomainPaused,
    classifyPopupCandidate: classifyPopupCandidate,
    buildCssSelectorForElement: buildCssSelectorForElement,
    createUndoStack: createUndoStack,
  };
});
