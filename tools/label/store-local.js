/*
 * Адаптер локального хранилища для tools/label/serve.js.
 * Реализует интерфейс store для FireLabel.mount(root, store, options).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FireLabelLocalStore = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STORAGE_KEY = 'firelabel.user';

  function create(opts) {
    const o = opts || {};
    const base = (o.baseUrl || '').replace(/\/+$/, '');
    let cachedUser = null;

    function getLocalUser() {
      try {
        const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : '';
        if (saved && saved.trim()) return saved.trim();
      } catch (e) { /* без localStorage */ }
      return cachedUser;
    }

    function headers(extra) {
      const h = Object.assign({}, extra || {});
      const u = getLocalUser();
      if (u) h['X-Label-User'] = encodeURIComponent(u);
      return h;
    }

    function check(res) {
      if (res.ok) return res;
      return res.json().catch(function () { return {}; }).then(function (body) {
        const msg = (body && body.error) ? body.error : ('Ошибка сервера: ' + res.status);
        throw new Error(msg);
      });
    }

    return {
      list: function () {
        return fetch(base + '/api/plans', { headers: headers() }).then(check).then(function (r) { return r.json(); });
      },

      image: function (id) {
        return fetch(base + '/api/image/' + encodeURIComponent(id), { headers: headers() }).then(check).then(function (r) { return r.blob(); });
      },

      load: function (id) {
        const urlJ = base + '/api/gt/' + encodeURIComponent(id) + '/json';
        const urlP = base + '/api/gt/' + encodeURIComponent(id) + '/png';
        return fetch(urlJ, { headers: headers() }).then(function (rj) {
          if (rj.status === 404) return null;
          return check(rj).then(function (r) { return r.json(); }).then(function (json) {
            return fetch(urlP, { headers: headers() }).then(function (rp) {
              if (rp.status === 404) return { png: null, json: json };
              return check(rp).then(function (r) { return r.blob(); }).then(function (png) {
                return { png: png, json: json };
              });
            });
          });
        });
      },

      save: function (id, pngBlob, json) {
        const urlP = base + '/api/gt/' + encodeURIComponent(id) + '/png';
        const urlJ = base + '/api/gt/' + encodeURIComponent(id) + '/json';
        return fetch(urlP, {
          method: 'PUT',
          headers: headers({ 'Content-Type': 'image/png' }),
          body: pngBlob
        }).then(check).then(function () {
          return fetch(urlJ, {
            method: 'PUT',
            headers: headers({ 'Content-Type': 'application/json; charset=utf-8' }),
            body: JSON.stringify(json)
          }).then(check);
        }).then(function () { /* готово */ });
      },

      setStatus: function (id, status, comment) {
        return fetch(base + '/api/gt/' + encodeURIComponent(id) + '/status', {
          method: 'POST',
          headers: headers({ 'Content-Type': 'application/json; charset=utf-8' }),
          body: JSON.stringify({ status: status, comment: comment || '' })
        }).then(check).then(function () { /* готово */ });
      },

      me: function () {
        return fetch(base + '/api/me', { headers: headers() }).then(check).then(function (r) { return r.json(); }).then(function (u) {
          cachedUser = u.id;
          return u;
        });
      },

      setMe: function (name) {
        const clean = String(name || '').trim().slice(0, 64);
        cachedUser = clean || null;
        try {
          if (typeof localStorage !== 'undefined') {
            if (clean) localStorage.setItem(STORAGE_KEY, clean);
            else localStorage.removeItem(STORAGE_KEY);
          }
        } catch (e) { /* без localStorage */ }
        return this.me();
      },

      aiStatus: function () {
        return fetch(base + '/api/ai-status', { headers: headers() }).then(check).then(function (r) { return r.json(); }).catch(function () {
          return { available: false };
        });
      }
    };
  }

  return { create: create };
}));
