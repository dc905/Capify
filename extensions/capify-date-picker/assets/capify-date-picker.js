/*
 * Capify storefront date picker.
 *
 * 1. Reads the capacity state embedded by the Liquid block.
 * 2. Reads the customer's cart (/cart.js) to know what they're buying.
 * 3. Uses the shared engine (window.CapifyEngine) to show which pickup dates
 *    fit THIS cart, and how many units are left.
 * 4. Saves the chosen date as the cart attribute "Pickup date".
 *
 * The checkout Function re-checks everything before payment, so this UI is
 * for convenience; it is not the security boundary.
 */
(function () {
  "use strict";

  var CART_EVENTS = ["cart:updated", "cart:change", "cart:refresh", "on:cart:change", "theme:cart:change"];

  function productGid(id) {
    return "gid://shopify/Product/" + id;
  }

  function t(root, key, vars) {
    var text = root.getAttribute("data-t-" + key) || "";
    if (vars && vars.date) text = text.replace("__DATE__", vars.date);
    if (vars && vars.count !== undefined) text = text.replace("__COUNT__", vars.count);
    return text;
  }

  function cartRoot() {
    // Works on stores with a subfolder locale, e.g. /fr/cart.js
    return (window.Shopify && window.Shopify.routes && window.Shopify.routes.root) || "/";
  }

  function fetchCart() {
    return fetch(cartRoot() + "cart.js", { headers: { Accept: "application/json" } }).then(function (r) {
      if (!r.ok) throw new Error("cart " + r.status);
      return r.json();
    });
  }

  function saveDate(attributeKey, date) {
    var attributes = {};
    attributes[attributeKey] = date;
    return fetch(cartRoot() + "cart/update.js", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ attributes: attributes }),
    }).then(function (r) {
      if (!r.ok) throw new Error("update " + r.status);
      return r.json();
    });
  }

  /** Short label for a date button: "Sat, Nov 28" / "sam. 28 nov." */
  function shortDate(date, lang) {
    try {
      return new Date(date + "T00:00:00Z").toLocaleDateString(lang === "fr" ? "fr-CA" : "en-CA", {
        weekday: "short",
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      });
    } catch (e) {
      return date;
    }
  }

  /** True inside the theme editor, where merchants place and style the block. */
  function inThemeEditor() {
    return !!(window.Shopify && window.Shopify.designMode);
  }

  function currentProductQuantity() {
    var input = document.querySelector('form[action*="/cart/add"] [name="quantity"]');
    var n = input ? parseInt(input.value, 10) : 1;
    return n > 0 ? n : 1;
  }

  function Picker(root) {
    this.root = root;
    this.engine = window.CapifyEngine;
    this.lang = (root.getAttribute("data-lang") || "en").toLowerCase().indexOf("fr") === 0 ? "fr" : "en";
    this.days = parseInt(root.getAttribute("data-days"), 10) || 14;
    this.productId = root.getAttribute("data-product-id");
    this.status = root.querySelector("[data-capify-status]");
    this.grid = root.querySelector("[data-capify-grid]");
    var raw = root.querySelector("[data-capify-state]");
    this.state = this.engine.parseState(raw ? raw.textContent : null);
    this.selected = null;
  }

  Picker.prototype.setStatus = function (text, isError) {
    this.status.textContent = text;
    this.status.classList.toggle("capify-picker__status--error", !!isError);
  };

  /** Cart lines in the engine's format, plus the product being viewed. */
  Picker.prototype.linesFrom = function (cart) {
    var lines = (cart.items || []).map(function (item) {
      return { productId: productGid(item.product_id), quantity: item.quantity };
    });
    if (this.productId) {
      var gid = productGid(this.productId);
      var inCart = lines.some(function (l) { return l.productId === gid; });
      if (!inCart) lines.push({ productId: gid, quantity: currentProductQuantity() });
    }
    return lines;
  };

  Picker.prototype.refresh = function () {
    var self = this;
    if (!self.state) return;
    return fetchCart()
      .then(function (cart) {
        self.render(cart);
      })
      .catch(function () {
        self.root.hidden = true;
      });
  };

  Picker.prototype.render = function (cart) {
    var self = this;
    var E = self.engine;
    var lines = self.linesFrom(cart);

    // Empty cart: nothing to pick a date for. (In the theme editor we still
    // show it, so the merchant can see where the block sits.)
    if (lines.length === 0 && !inThemeEditor()) {
      self.root.hidden = true;
      return;
    }
    var now = E.shopNow(self.state.timezone || "UTC");
    var days = E.availability(self.state, now, lines, self.days);

    // Nothing in the cart is capacity-limited: stay out of the way.
    if (!days.length || days[0].rules.length === 0) {
      self.root.hidden = true;
      return;
    }
    self.root.hidden = false;

    var key = self.state.attributeKey || E.DEFAULT_ATTRIBUTE_KEY;
    var chosen = (cart.attributes && cart.attributes[key]) || null;
    var chosenStillValid = days.some(function (d) { return d.date === chosen && d.available; });
    self.selected = chosenStillValid ? chosen : null;

    self.grid.innerHTML = "";
    days.forEach(function (day) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "capify-day";
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", day.date === self.selected ? "true" : "false");
      btn.disabled = !day.available;

      var label = document.createElement("span");
      label.className = "capify-day__date";
      label.textContent = shortDate(day.date, self.lang);
      btn.setAttribute("aria-label", E.formatDate(day.date, self.lang) + ", " + self.describe(day));

      var info = document.createElement("span");
      info.className = "capify-day__info";
      info.textContent = self.describe(day);

      btn.appendChild(label);
      btn.appendChild(info);
      btn.addEventListener("click", function () { self.choose(key, day.date); });
      self.grid.appendChild(btn);
    });

    var anyAvailable = days.some(function (d) { return d.available; });
    if (self.selected) {
      self.setStatus(t(self.root, "selected", { date: E.formatDate(self.selected, self.lang) }));
    } else if (chosen) {
      self.setStatus(t(self.root, "stale"), true);
    } else if (!anyAvailable) {
      self.setStatus(t(self.root, "none"), true);
    } else {
      self.setStatus(t(self.root, "required"));
    }
  };

  /** Text under each date: "8 left", "Full", "Closed". */
  Picker.prototype.describe = function (day) {
    if (day.reason === "CLOSED") return t(this.root, "closed");
    // Theme editor preview with an empty cart: no cart to check against.
    if (day.rules.every(function (r) { return r.capacity === 0; })) return t(this.root, "closed");
    if (day.reason === "OVER_CAPACITY") return t(this.root, "full");
    if (!day.available) return t(this.root, "unavailable");
    var remaining = Math.min.apply(null, day.rules.map(function (r) { return r.remaining; }));
    return t(this.root, "left", { count: remaining });
  };

  Picker.prototype.choose = function (key, date) {
    var self = this;
    self.setStatus(t(self.root, "loading"));
    saveDate(key, date)
      .then(function (cart) {
        self.render(cart);
        document.dispatchEvent(new CustomEvent("capify:date-selected", { detail: { date: date } }));
      })
      .catch(function () {
        self.setStatus(t(self.root, "save-error"), true);
      });
  };

  function init() {
    if (!window.CapifyEngine) return;
    var pickers = [];
    document.querySelectorAll("[data-capify-picker]").forEach(function (root) {
      if (root.__capify) return;
      root.__capify = true;
      var picker = new Picker(root);
      if (!picker.state) return;
      pickers.push(picker);
      picker.refresh();
    });

    // Re-check when the cart changes (themes emit different event names).
    var refreshAll = function () { pickers.forEach(function (p) { p.refresh(); }); };
    CART_EVENTS.forEach(function (name) { document.addEventListener(name, refreshAll); });
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible") refreshAll();
    });
    document.addEventListener("change", function (e) {
      if (e.target && e.target.name && /quantity|updates/.test(e.target.name)) setTimeout(refreshAll, 400);
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
