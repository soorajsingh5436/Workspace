(function () {
  const storageKey = "goodwords.posts";
  const draftStorageKey = "goodwords.draft";
  const engagementStorageKey = "goodwords.engagement";
  const mediaDatabase = "goodwords.media";
  const mediaStore = "attachments";
  const categories = ["Personal", "Lifestyle", "Travel", "Food", "Technology", "Culture", "Learning", "Other"];
  const maxImages = 4;
  const maxImageBytes = 5 * 1024 * 1024;
  const maxVideoBytes = 25 * 1024 * 1024;
  const activeObjectUrls = [];

  function isSafeUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === "http:" || url.protocol === "https:";
    } catch (error) {
      return false;
    }
  }

  function isBlogMedia(media) {
    if (media === null || typeof media !== "object"
      || !["image", "video", "link"].includes(media.kind)
      || (media.caption !== undefined && typeof media.caption !== "string")
      || (media.id !== undefined && (typeof media.id !== "string" || !/^[a-z0-9_-]{1,100}$/i.test(media.id)))) {
      return false;
    }

    if (media.source === "upload") {
      return media.kind !== "link" && typeof media.mediaId === "string";
    }

    return media.source === "url" && isSafeUrl(media.url);
  }

  function isBlogPost(post) {
    return post !== null
      && typeof post === "object"
      && typeof post.id === "string"
      && typeof post.title === "string"
      && categories.includes(post.category)
      && typeof post.excerpt === "string"
      && typeof post.content === "string"
      && typeof post.author === "string"
      && typeof post.createdAt === "string"
      && !Number.isNaN(Date.parse(post.createdAt))
      && (post.contentHtml === undefined || typeof post.contentHtml === "string")
      && (post.media === undefined || (Array.isArray(post.media) && post.media.every(isBlogMedia)));
  }

  function getBlogPosts() {
    const saved = window.localStorage.getItem(storageKey);
    if (saved === null) {
      return [];
    }

    const posts = JSON.parse(saved);
    if (!Array.isArray(posts) || posts.some(function (post) { return !isBlogPost(post); })) {
      throw new Error("Saved blog data is invalid. The posts could not be loaded.");
    }

    return posts;
  }

  function isPlainRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function getEngagementData() {
    const saved = window.localStorage.getItem(engagementStorageKey);
    if (saved === null) {
      return { likes: {}, comments: {} };
    }

    const data = JSON.parse(saved);
    if (!isPlainRecord(data) || !isPlainRecord(data.likes) || !isPlainRecord(data.comments)
      || Object.keys(data.likes).some(function (postId) { return typeof data.likes[postId] !== "boolean"; })
      || Object.keys(data.comments).some(function (postId) {
        return !Array.isArray(data.comments[postId]) || data.comments[postId].some(function (comment) {
          return !isPlainRecord(comment)
            || typeof comment.id !== "string"
            || typeof comment.name !== "string"
            || typeof comment.text !== "string"
            || typeof comment.createdAt !== "string"
            || Number.isNaN(Date.parse(comment.createdAt));
        });
      })) {
      throw new Error("Saved likes and comments have an unexpected format.");
    }

    return data;
  }

  function saveEngagementData(data) {
    window.localStorage.setItem(engagementStorageKey, JSON.stringify(data));
  }

  function openMediaDatabase() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) {
        reject(new Error("This browser does not support local media storage."));
        return;
      }

      const request = window.indexedDB.open(mediaDatabase, 1);
      request.onupgradeneeded = function () {
        if (!request.result.objectStoreNames.contains(mediaStore)) {
          request.result.createObjectStore(mediaStore);
        }
      };
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () {
        reject(request.error || new Error("The media database could not be opened."));
      };
      request.onblocked = function () {
        reject(new Error("The media database is busy in another tab. Close that tab and try again."));
      };
    });
  }

  function saveUploadedMedia(files) {
    return openMediaDatabase().then(function (database) {
      return new Promise(function (resolve, reject) {
        const transaction = database.transaction(mediaStore, "readwrite");
        const store = transaction.objectStore(mediaStore);

        files.forEach(function (item) {
          store.put({
            blob: item.file,
            name: item.file.name,
            type: item.file.type
          }, item.mediaId);
        });

        transaction.oncomplete = function () {
          database.close();
          resolve();
        };
        transaction.onerror = function () {
          database.close();
          reject(transaction.error || new Error("The uploaded media could not be saved."));
        };
        transaction.onabort = function () {
          database.close();
          reject(transaction.error || new Error("Saving the uploaded media was cancelled."));
        };
      });
    });
  }

  function removeUploadedMedia(mediaIds) {
    if (mediaIds.length === 0) {
      return Promise.resolve();
    }

    return openMediaDatabase().then(function (database) {
      return new Promise(function (resolve, reject) {
        const transaction = database.transaction(mediaStore, "readwrite");
        const store = transaction.objectStore(mediaStore);
        mediaIds.forEach(function (mediaId) { store.delete(mediaId); });
        transaction.oncomplete = function () {
          database.close();
          resolve();
        };
        transaction.onerror = function () {
          database.close();
          reject(transaction.error || new Error("Temporary uploaded media could not be removed."));
        };
        transaction.onabort = function () {
          database.close();
          reject(transaction.error || new Error("Removing temporary uploaded media was cancelled."));
        };
      });
    });
  }

  function loadUploadedMedia(mediaId) {
    return openMediaDatabase().then(function (database) {
      return new Promise(function (resolve, reject) {
        const transaction = database.transaction(mediaStore, "readonly");
        const request = transaction.objectStore(mediaStore).get(mediaId);
        request.onsuccess = function () {
          database.close();
          if (!request.result || !request.result.blob) {
            reject(new Error("The uploaded file is missing from this browser."));
            return;
          }
          resolve(request.result);
        };
        request.onerror = function () {
          database.close();
          reject(request.error || new Error("The uploaded file could not be opened."));
        };
      });
    });
  }

  function createId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function fileDescription(file) {
    return file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  }

  function readOptionalUrl(value, label) {
    const trimmed = value.trim();
    if (!trimmed) {
      return "";
    }

    if (!isSafeUrl(trimmed)) {
      throw new Error(label + " must be a valid http or https URL.");
    }

    return new URL(trimmed).href;
  }

  function validateUploads(imageFiles, videoFile) {
    if (imageFiles.length > maxImages) {
      throw new Error("Choose no more than " + maxImages + " images.");
    }
    imageFiles.forEach(function (file) {
      if (!file.type.startsWith("image/")) {
        throw new Error("Choose a supported image file.");
      }
      if (file.size > maxImageBytes) {
        throw new Error("Each image must be 5 MB or smaller.");
      }
    });
    if (videoFile && !videoFile.type.startsWith("video/")) {
      throw new Error("Choose a supported video file.");
    }
    if (videoFile && videoFile.size > maxVideoBytes) {
      throw new Error("The video must be 25 MB or smaller.");
    }
  }

  function sanitizeRichHtml(html) {
    const parsed = new DOMParser().parseFromString(html, "text/html");
    const output = document.createElement("div");
    const allowedTags = new Set(["a", "blockquote", "br", "div", "em", "h2", "h3", "li", "ol", "p", "span", "strong", "u", "ul"]);
    const fontSizes = { "1": "12px", "2": "14px", "3": "16px", "4": "18px", "5": "24px", "6": "32px", "7": "40px" };
    const allowedFontSizes = Object.keys(fontSizes).map(function (size) { return fontSizes[size]; });
    const fontFamilies = {
      arial: "Arial, sans-serif",
      georgia: 'Georgia, "Times New Roman", serif',
      monospace: "monospace"
    };

    function safeFontFamily(value) {
      const family = value.replace(/["']/g, "").split(",")[0].trim().toLowerCase();
      return fontFamilies[family] || "";
    }

    function copyNode(node, parent) {
      if (node.nodeType === Node.TEXT_NODE) {
        parent.appendChild(document.createTextNode(node.nodeValue));
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) {
        return;
      }

      const sourceTag = node.tagName.toLowerCase();
      if (["audio", "embed", "iframe", "img", "object", "script", "style", "svg", "video"].includes(sourceTag)) {
        return;
      }

      const tag = sourceTag === "b" ? "strong" : sourceTag === "i" ? "em" : sourceTag === "font" ? "span" : sourceTag;
      if (!allowedTags.has(tag)) {
        Array.from(node.childNodes).forEach(function (child) { copyNode(child, parent); });
        return;
      }

      const element = document.createElement(tag);
      if (sourceTag === "font") {
        const size = fontSizes[node.getAttribute("size")];
        const family = safeFontFamily(node.getAttribute("face") || "");
        if (size) {
          element.style.fontSize = size;
        }
        if (family) {
          element.style.fontFamily = family;
        }
      } else if (tag === "span") {
        const mediaId = node.getAttribute("data-media-id");
        if (mediaId && /^[a-z0-9_-]{1,100}$/i.test(mediaId)) {
          element.setAttribute("data-media-id", mediaId);
          parent.appendChild(element);
          return;
        }
        const size = node.style.fontSize;
        const family = safeFontFamily(node.style.fontFamily || "");
        if (allowedFontSizes.includes(size)) {
          element.style.fontSize = size;
        }
        if (family) {
          element.style.fontFamily = family;
        }
      } else if (tag === "a") {
        const href = node.getAttribute("href") || "";
        if (isSafeUrl(href)) {
          element.href = href;
          element.target = "_blank";
          element.rel = "noopener noreferrer";
        }
      }

      Array.from(node.childNodes).forEach(function (child) { copyNode(child, element); });
      parent.appendChild(element);
    }

    Array.from(parsed.body.childNodes).forEach(function (node) { copyNode(node, output); });
    return output.innerHTML;
  }

  function getRichContent(editor) {
    const html = sanitizeRichHtml(editor.innerHTML);
    const textContainer = document.createElement("div");
    textContainer.innerHTML = html;
    return {
      html: html,
      text: (textContainer.innerText || textContainer.textContent).trim()
    };
  }

  function mediaLabel(media) {
    const type = media.kind === "link" ? "Link" : media.kind === "image" ? "Image" : "Video";
    const description = media.caption || (media.source === "url" ? new URL(media.url).hostname : "Uploaded " + type.toLowerCase());
    return type + " · " + description;
  }

  function hydrateEditorMediaMarkers(editor, mediaItems) {
    Array.from(editor.querySelectorAll("span[data-media-id]")).forEach(function (marker) {
      const media = mediaItems.find(function (item) { return item.id === marker.dataset.mediaId; });
      if (!media) {
        marker.remove();
        return;
      }

      marker.className = "inline-media-marker";
      marker.contentEditable = "false";
      marker.textContent = mediaLabel(media);
    });
  }

  function insertEditorMediaMarker(editor, media, restoreSelection) {
    restoreSelection();
    const selection = window.getSelection();
    let range;
    if (selection && selection.rangeCount > 0 && editor.contains(selection.anchorNode)) {
      range = selection.getRangeAt(0);
    } else {
      range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
    }

    range.deleteContents();
    const marker = document.createElement("span");
    marker.className = "inline-media-marker";
    marker.dataset.mediaId = media.id;
    marker.contentEditable = "false";
    marker.textContent = mediaLabel(media);
    range.insertNode(marker);
    const spacer = document.createTextNode("\u00a0");
    marker.parentNode.insertBefore(spacer, marker.nextSibling);

    const nextRange = document.createRange();
    nextRange.setStartAfter(spacer);
    nextRange.collapse(true);
    selection.removeAllRanges();
    selection.addRange(nextRange);
    restoreSelection.remember();
    editor.focus();
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function bindEditorToolbar(editor) {
    const toolbar = document.getElementById("editor-toolbar");
    let savedRange = null;

    function saveSelection() {
      const selection = window.getSelection();
      if (selection && selection.rangeCount > 0 && editor.contains(selection.anchorNode)) {
        savedRange = selection.getRangeAt(0).cloneRange();
      }
    }

    function restoreSelection() {
      editor.focus();
      if (savedRange) {
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(savedRange);
      }
    }
    restoreSelection.remember = saveSelection;

    document.addEventListener("selectionchange", saveSelection);
    toolbar.addEventListener("mousedown", function (event) {
      if (event.target.closest("button[data-command]")) {
        saveSelection();
        event.preventDefault();
      }
    });
    toolbar.addEventListener("click", function (event) {
      const button = event.target.closest("button[data-command]");
      if (button) {
        restoreSelection();
        document.execCommand(button.dataset.command, false, null);
      }
    });
    [
      { id: "font-size", command: "fontSize" },
      { id: "font-style", command: "fontName" },
      { id: "block-style", command: "formatBlock" }
    ].forEach(function (control) {
      document.getElementById(control.id).addEventListener("change", function (event) {
        restoreSelection();
        document.execCommand(control.command, false, event.target.value);
      });
    });

    return restoreSelection;
  }

  function showComposer() {
    const form = document.getElementById("blog-form");
    if (!form) {
      return;
    }

    const status = document.getElementById("form-status");
    const editor = document.getElementById("post-editor");
    const draftStatus = document.getElementById("draft-status");
    const writerCount = document.getElementById("writer-count");
    const mediaDetails = document.getElementById("media-details");
    const submitButton = form.querySelector('button[type="submit"]');
    const editingId = new URLSearchParams(window.location.search).get("edit");
    let editingPost = null;
    let retainedMedia = [];
    let draftTimeout = null;
    const createdUploadIds = new Set();
    const draftUploadedMediaIds = new Set();
    const restoreEditorSelection = bindEditorToolbar(editor);

    function updateWriterCount() {
      const text = getRichContent(editor).text;
      const words = text ? text.split(/\s+/).length : 0;
      writerCount.textContent = words + (words === 1 ? " word" : " words") + " · " + text.length + " characters";
    }

    function saveDraft() {
      window.clearTimeout(draftTimeout);
      draftTimeout = null;
      const richContent = getRichContent(editor);
      const fieldIds = ["post-title", "post-category", "post-author", "post-excerpt", "image-url", "image-alt", "video-url", "video-caption", "link-url", "link-label"];
      const draft = {
        version: 1,
        content: richContent.text,
        contentHtml: richContent.html,
        media: retainedMedia.map(function (media) {
          return {
            id: media.id,
            kind: media.kind,
            source: media.source,
            mediaId: media.mediaId,
            url: media.url,
            caption: media.caption
          };
        })
      };
      fieldIds.forEach(function (id) {
        draft[id] = document.getElementById(id).value;
      });

      const hasContent = fieldIds.some(function (id) { return draft[id].trim() !== ""; })
        || richContent.text !== "" || retainedMedia.length > 0;
      try {
        if (hasContent) {
          draft.savedAt = new Date().toISOString();
          window.localStorage.setItem(draftStorageKey, JSON.stringify(draft));
          draftStatus.textContent = "Draft saved on this device.";
        } else {
          window.localStorage.removeItem(draftStorageKey);
          draftStatus.textContent = "Drafts are saved automatically on this device.";
        }
        return true;
      } catch (error) {
        draftStatus.textContent = "Draft could not be saved. " + error.message;
        return false;
      }
    }

    function restoreDraft() {
      const saved = window.localStorage.getItem(draftStorageKey);
      if (saved === null) {
        return false;
      }

      const draft = JSON.parse(saved);
      const fieldIds = ["post-title", "post-category", "post-author", "post-excerpt", "image-url", "image-alt", "video-url", "video-caption", "link-url", "link-label"];
      if (draft === null || typeof draft !== "object" || draft.version !== 1
        || typeof draft.content !== "string" || typeof draft.contentHtml !== "string"
        || fieldIds.some(function (id) { return typeof draft[id] !== "string"; })
        || (draft.media !== undefined && (!Array.isArray(draft.media) || !draft.media.every(function (media) {
          return isBlogMedia(media) && typeof media.id === "string";
        })))) {
        throw new Error("The saved draft has an unexpected format.");
      }

      retainedMedia = draft.media || [];
      retainedMedia.forEach(function (media) {
        if (media.source === "upload") {
          createdUploadIds.add(media.mediaId);
          draftUploadedMediaIds.add(media.mediaId);
        }
      });
      fieldIds.forEach(function (id) {
        document.getElementById(id).value = draft[id];
      });
      if (draft.contentHtml) {
        editor.innerHTML = sanitizeRichHtml(draft.contentHtml);
      } else {
        editor.textContent = draft.content;
      }
      hydrateEditorMediaMarkers(editor, retainedMedia);
      return true;
    }

    function scheduleDraftSave() {
      updateWriterCount();
      if (editingPost) {
        draftStatus.textContent = "Changes will be saved when you select Save changes.";
        return;
      }

      draftStatus.textContent = "Unsaved changes";
      window.clearTimeout(draftTimeout);
      draftTimeout = window.setTimeout(saveDraft, 700);
    }

    function renderExistingMedia() {
      const panel = document.getElementById("existing-media");
      const list = document.getElementById("existing-media-list");
      const note = document.getElementById("edit-media-note");
      list.replaceChildren();
      panel.hidden = retainedMedia.length === 0;
      note.hidden = !editingPost || !editingPost.media || editingPost.media.length === 0;
      note.textContent = retainedMedia.length > 0
        ? "Keep existing media, or remove items below. Changes apply when you save."
        : "All existing media will be removed when you save changes.";

      retainedMedia.forEach(function (media) {
        const labelText = mediaLabel(media);
        const item = document.createElement("li");
        const label = document.createElement("span");
        label.className = "existing-media-label";
        label.textContent = labelText;
        const insertButton = document.createElement("button");
        insertButton.className = "media-insert-existing-button";
        insertButton.type = "button";
        insertButton.textContent = "Insert at cursor";
        insertButton.addEventListener("click", function () {
          insertEditorMediaMarker(editor, media, restoreEditorSelection);
          scheduleDraftSave();
          mediaDetails.open = true;
        });
        const removeButton = document.createElement("button");
        removeButton.className = "media-remove-button";
        removeButton.type = "button";
        removeButton.textContent = "Remove";
        removeButton.setAttribute("aria-label", "Remove " + labelText);
        removeButton.addEventListener("click", async function () {
          retainedMedia = retainedMedia.filter(function (itemMedia) { return itemMedia.id !== media.id; });
          Array.from(editor.querySelectorAll('span[data-media-id="' + media.id + '"]')).forEach(function (marker) {
            marker.remove();
          });
          renderExistingMedia();
          const draftSaved = editingPost || saveDraft();
          if (editingPost) {
            scheduleDraftSave();
          }
          if (!draftSaved) {
            return;
          }
          if (!editingPost && media.source === "upload" && draftUploadedMediaIds.has(media.mediaId)) {
            let isUsedByPost;
            try {
              isUsedByPost = getBlogPosts().some(function (post) {
                return Array.isArray(post.media) && post.media.some(function (itemMedia) {
                  return itemMedia.source === "upload" && itemMedia.mediaId === media.mediaId;
                });
              });
            } catch (error) {
              draftStatus.textContent = "The draft media was removed, but saved posts could not be checked before deleting its upload. " + error.message;
              return;
            }
            if (!isUsedByPost) {
              try {
                await removeUploadedMedia([media.mediaId]);
                draftUploadedMediaIds.delete(media.mediaId);
                createdUploadIds.delete(media.mediaId);
              } catch (error) {
                draftStatus.textContent = "Media was removed from the draft, but its uploaded file could not be deleted. " + error.message;
                return;
              }
            }
          }
          draftStatus.textContent = editingPost
            ? "Media will be removed when you save changes."
            : "Media removed from this draft.";
        });
        item.append(label, insertButton, removeButton);
        list.appendChild(item);
      });
    }

    function insertUrlMedia(kind) {
      const urlField = kind === "image" ? "image-url" : kind === "video" ? "video-url" : "link-url";
      const captionField = kind === "image" ? "image-alt" : kind === "video" ? "video-caption" : "link-label";
      const fieldLabel = kind === "image" ? "Image URL" : kind === "video" ? "Video URL" : "Website URL";
      try {
        const url = readOptionalUrl(document.getElementById(urlField).value, fieldLabel);
        if (!url) {
          throw new Error("Enter a " + fieldLabel.toLowerCase() + " before placing it in your story.");
        }
        const media = {
          id: createId(),
          kind: kind,
          source: "url",
          url: url,
          caption: document.getElementById(captionField).value.trim()
        };
        if (kind === "link" && !media.caption) {
          media.caption = new URL(url).hostname;
        }
        insertEditorMediaMarker(editor, media, restoreEditorSelection);
        retainedMedia.push(media);
        document.getElementById(urlField).value = "";
        document.getElementById(captionField).value = "";
        renderExistingMedia();
        scheduleDraftSave();
        mediaDetails.open = true;
      } catch (error) {
        mediaDetails.open = true;
        status.textContent = error.message;
      }
    }

    async function insertUploadedFiles(kind) {
      const input = document.getElementById(kind === "image" ? "image-files" : "video-file");
      const files = kind === "image" ? Array.from(input.files) : (input.files[0] ? [input.files[0]] : []);
      if (files.length === 0) {
        status.textContent = "Choose a " + kind + " file before placing it in your story.";
        mediaDetails.open = true;
        return;
      }

      const stagedCount = retainedMedia.filter(function (media) {
        return media.kind === kind && media.source === "upload"
          && (media.file || draftUploadedMediaIds.has(media.mediaId));
      }).length;
      if (kind === "image" && stagedCount + files.length > maxImages) {
        status.textContent = "Choose no more than " + maxImages + " images.";
        return;
      }
      if (kind === "video" && stagedCount + files.length > 1) {
        status.textContent = "Choose one video at a time.";
        return;
      }

      try {
        validateUploads(kind === "image" ? files : [], kind === "video" ? files[0] : null);
      } catch (error) {
        status.textContent = error.message;
        return;
      }

      const caption = document.getElementById(kind === "image" ? "image-alt" : "video-caption").value.trim();
      const uploads = files.map(function (file) {
        return { file: file, mediaId: createId(), kind: kind };
      });
      const mediaItems = uploads.map(function (upload) {
        return {
          id: createId(),
          kind: kind,
          source: "upload",
          mediaId: upload.mediaId,
          caption: caption,
          file: upload.file
        };
      });

      const button = document.getElementById(kind === "image" ? "insert-image-files" : "insert-video-file");
      button.disabled = true;
      try {
        if (!editingPost) {
          await saveUploadedMedia(uploads);
          uploads.forEach(function (upload) {
            draftUploadedMediaIds.add(upload.mediaId);
          });
        }
        mediaItems.forEach(function (media) {
          retainedMedia.push(media);
          createdUploadIds.add(media.mediaId);
          insertEditorMediaMarker(editor, media, restoreEditorSelection);
        });
        input.value = "";
        document.getElementById(kind === "image" ? "image-alt" : "video-caption").value = "";
        renderExistingMedia();
        scheduleDraftSave();
        mediaDetails.open = true;
        status.textContent = "";
      } catch (error) {
        status.textContent = "The selected file could not be placed in your story. " + error.message;
      } finally {
        button.disabled = false;
      }
    }

    document.getElementById("insert-image-url").addEventListener("click", function () { insertUrlMedia("image"); });
    document.getElementById("insert-video-url").addEventListener("click", function () { insertUrlMedia("video"); });
    document.getElementById("insert-link-url").addEventListener("click", function () { insertUrlMedia("link"); });
    document.getElementById("insert-image-files").addEventListener("click", function () { insertUploadedFiles("image"); });
    document.getElementById("insert-video-file").addEventListener("click", function () { insertUploadedFiles("video"); });

    if (editingId) {
      try {
        editingPost = getBlogPosts().find(function (post) { return post.id === editingId; });
      } catch (error) {
        status.textContent = "This blog could not be opened for editing. " + error.message;
      }

      if (!editingPost) {
        if (!status.textContent) {
          status.textContent = "This blog could not be found. Return to the blog list and try again.";
        }
        submitButton.disabled = true;
        return;
      }

      document.title = "Edit blog — Goodwords";
      document.getElementById("composer-eyebrow").textContent = "Make changes to your story";
      document.getElementById("composer-title").textContent = "Edit your blog.";
      document.getElementById("composer-description").textContent = "Update your words and formatting, then save your changes.";
      document.getElementById("post-title").value = editingPost.title;
      document.getElementById("post-category").value = editingPost.category;
      document.getElementById("post-author").value = editingPost.author;
      document.getElementById("post-excerpt").value = editingPost.excerpt;
      if (editingPost.contentHtml) {
        editor.innerHTML = sanitizeRichHtml(editingPost.contentHtml);
      } else {
        editor.textContent = editingPost.content;
      }
      retainedMedia = Array.isArray(editingPost.media) ? editingPost.media.slice() : [];
      retainedMedia.forEach(function (media) {
        if (!media.id) {
          media.id = createId();
        }
      });
      hydrateEditorMediaMarkers(editor, retainedMedia);
      renderExistingMedia();
      mediaDetails.open = retainedMedia.length > 0;
      draftStatus.textContent = "Editing a published blog.";
      submitButton.textContent = "Save changes";
    } else {
      try {
        if (restoreDraft()) {
          draftStatus.textContent = "Draft restored from this device.";
        }
        mediaDetails.open = retainedMedia.length > 0;
      } catch (error) {
        draftStatus.textContent = "Saved draft could not be restored. " + error.message;
      }
      renderExistingMedia();
    }
    updateWriterCount();
    form.addEventListener("input", scheduleDraftSave);
    form.addEventListener("change", scheduleDraftSave);
    window.addEventListener("pagehide", function () {
      if (!editingPost && draftTimeout !== null) {
        saveDraft();
      }
    });

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      status.textContent = "";

      if (!editingPost) {
        saveDraft();
      }
      if (!form.reportValidity()) {
        return;
      }

      const richContent = getRichContent(editor);
      if (richContent.text.length > 20000) {
        status.textContent = "Your blog must be 20,000 characters or fewer.";
        return;
      }
      document.getElementById("post-content").value = richContent.text;
      document.getElementById("post-content-html").value = richContent.html;
      const values = new FormData(form);
      const title = values.get("title").trim();
      const excerpt = values.get("excerpt").trim();
      const content = values.get("content").trim();
      const imageUrlValue = values.get("imageUrl");
      const imageAlt = values.get("imageAlt").trim();
      const videoUrlValue = values.get("videoUrl");
      const videoCaption = values.get("videoCaption").trim();
      const linkUrlValue = values.get("linkUrl");
      const linkLabel = values.get("linkLabel").trim();
      const imageFiles = Array.from(document.getElementById("image-files").files);
      const videoFile = document.getElementById("video-file").files[0] || null;
      const stagedMedia = retainedMedia.filter(function (media) { return media.file; });
      const stagedImages = stagedMedia.filter(function (media) { return media.kind === "image"; });
      const stagedVideos = stagedMedia.filter(function (media) { return media.kind === "video"; });

      if (!title || !excerpt || !content) {
        status.textContent = "Please add a title, short introduction, and blog text before publishing.";
        return;
      }

      let imageUrl;
      let videoUrl;
      let linkUrl;
      let uploads;
      try {
        imageUrl = readOptionalUrl(imageUrlValue, "Image URL");
        videoUrl = readOptionalUrl(videoUrlValue, "Video URL");
        linkUrl = readOptionalUrl(linkUrlValue, "Website URL");
        if (stagedVideos.length + (videoFile ? 1 : 0) > 1) {
          throw new Error("Choose one video at a time.");
        }
        validateUploads(imageFiles.concat(stagedImages.map(function (media) { return media.file; })), videoFile || (stagedVideos[0] && stagedVideos[0].file));

        uploads = stagedMedia.map(function (media) {
          return { file: media.file, mediaId: media.mediaId, kind: media.kind };
        }).concat(imageFiles.map(function (file) {
          return { file: file, mediaId: createId(), kind: "image" };
        }));
        if (videoFile) {
          uploads.push({ file: videoFile, mediaId: createId(), kind: "video" });
        }
      } catch (error) {
        mediaDetails.open = true;
        status.textContent = error.message;
        return;
      }

      const media = [];
      if (imageUrl) {
        media.push({ id: createId(), kind: "image", source: "url", url: imageUrl, caption: imageAlt });
      }
      if (videoUrl) {
        media.push({ id: createId(), kind: "video", source: "url", url: videoUrl, caption: videoCaption });
      }
      if (linkUrl) {
        media.push({
          id: createId(),
          kind: "link",
          source: "url",
          url: linkUrl,
          caption: linkLabel || new URL(linkUrl).hostname
        });
      }
      uploads.forEach(function (item) {
        if (retainedMedia.some(function (retained) { return retained.mediaId === item.mediaId; })) {
          return;
        }
        media.push({
          id: createId(),
          kind: item.kind,
          source: "upload",
          mediaId: item.mediaId,
          caption: item.kind === "image" ? (imageAlt || fileDescription(item.file)) : videoCaption
        });
      });

      const post = {
        id: editingPost ? editingPost.id : createId(),
        title: title,
        category: values.get("category"),
        excerpt: excerpt,
        content: content,
        contentHtml: values.get("contentHtml"),
        author: values.get("author").trim() || "Goodwords writer",
        createdAt: editingPost ? editingPost.createdAt : new Date().toISOString(),
        updatedAt: editingPost ? new Date().toISOString() : undefined,
        media: retainedMedia.map(function (item) {
          const savedMedia = Object.assign({}, item);
          delete savedMedia.file;
          return savedMedia;
        }).concat(media)
      };

      submitButton.disabled = true;
      status.textContent = editingPost ? "Saving your changes..." : "Saving your blog...";
      let uploadedMediaSaved = false;
      try {
        const posts = getBlogPosts();
        if (editingPost && !posts.some(function (existingPost) { return existingPost.id === editingPost.id; })) {
          throw new Error("This blog no longer exists in saved posts.");
        }
        if (uploads.length > 0) {
          await saveUploadedMedia(uploads);
          uploadedMediaSaved = true;
        }
        const nextPosts = editingPost
          ? posts.map(function (existingPost) { return existingPost.id === editingPost.id ? post : existingPost; })
          : [post].concat(posts);
        window.localStorage.setItem(storageKey, JSON.stringify(nextPosts));
        let draftCleanupFailed = false;
        let mediaCleanupFailed = false;
        if (!editingPost) {
          try {
            window.localStorage.removeItem(draftStorageKey);
          } catch (error) {
            draftCleanupFailed = true;
          }
        }
        const retainedMediaIds = new Set(retainedMedia.filter(function (item) {
          return item.source === "upload";
        }).map(function (item) { return item.mediaId; }));
        const removedMediaIds = editingPost ? (editingPost.media || []).filter(function (item) {
          return item.source === "upload" && !retainedMediaIds.has(item.mediaId);
        }).map(function (item) { return item.mediaId; }) : [];
        const pendingDraftMediaIds = !editingPost && draftCleanupFailed
          ? Array.from(draftUploadedMediaIds)
          : [];
        const unreferencedMediaIds = Array.from(new Set(removedMediaIds.concat(Array.from(createdUploadIds)))).filter(function (mediaId) {
          if (pendingDraftMediaIds.includes(mediaId)) {
            return false;
          }
          return !nextPosts.some(function (savedPost) {
            return Array.isArray(savedPost.media) && savedPost.media.some(function (item) {
              return item.source === "upload" && item.mediaId === mediaId;
            });
          });
        });
        try {
          await removeUploadedMedia(unreferencedMediaIds);
        } catch (error) {
          mediaCleanupFailed = true;
        }
        const destination = editingPost
          ? "blogpost.html?updated=1" + (mediaCleanupFailed ? "&mediaCleanup=failed" : "")
          : "blogpost.html?published=1" + (draftCleanupFailed ? "&draftCleanup=failed" : "")
            + (mediaCleanupFailed ? "&mediaCleanup=failed" : "");
        window.location.href = destination;
      } catch (error) {
        let message = error.message || "An unexpected storage error occurred.";
        if (uploadedMediaSaved) {
          try {
            await removeUploadedMedia(uploads.map(function (item) { return item.mediaId; }));
          } catch (cleanupError) {
            message += " Temporary uploaded files could not be removed: " + cleanupError.message;
          }
        }
        status.textContent = "Your blog could not be saved. " + message;
        submitButton.disabled = false;
      }
    });
  }

  function makeVideoPreviewLink(url, label, caption, thumbnailUrl) {
    const link = document.createElement("a");
    link.className = "video-thumbnail" + (thumbnailUrl ? "" : " video-thumbnail-fallback");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.setAttribute("aria-label", caption ? "Watch video: " + caption : label);

    if (thumbnailUrl) {
      const image = document.createElement("img");
      image.alt = "";
      image.loading = "lazy";
      image.referrerPolicy = "no-referrer";
      image.addEventListener("error", function () {
        image.remove();
        link.classList.add("video-thumbnail-fallback");
      });
      image.src = thumbnailUrl;
      link.appendChild(image);
    }

    const playButton = document.createElement("span");
    playButton.className = "video-thumbnail-play";
    playButton.setAttribute("aria-hidden", "true");
    link.appendChild(playButton);
    const linkLabel = document.createElement("span");
    linkLabel.className = "video-thumbnail-label";
    linkLabel.textContent = label;
    link.appendChild(linkLabel);
    return link;
  }

  function makeExternalVideo(url, caption) {
    const parsedUrl = new URL(url);
    const host = parsedUrl.hostname.toLowerCase().replace(/^www\./, "");
    let embedUrl = "";
    let youtubeVideoId = "";

    if (host === "youtu.be") {
      const videoId = parsedUrl.pathname.slice(1).split("/")[0];
      if (/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
        youtubeVideoId = videoId;
        embedUrl = "https://www.youtube-nocookie.com/embed/" + videoId;
      }
    } else if (host === "youtube.com" || host === "m.youtube.com") {
      const pathMatch = parsedUrl.pathname.match(/^\/(?:embed|shorts)\/([A-Za-z0-9_-]{11})/);
      const videoId = parsedUrl.searchParams.get("v") || (pathMatch && pathMatch[1]);
      if (videoId && /^[A-Za-z0-9_-]{11}$/.test(videoId)) {
        youtubeVideoId = videoId;
        embedUrl = "https://www.youtube-nocookie.com/embed/" + videoId;
      }
    } else if (host === "vimeo.com" || host === "player.vimeo.com") {
      const videoId = parsedUrl.pathname.match(/\/(\d+)\/?$/);
      if (videoId) {
        embedUrl = "https://player.vimeo.com/video/" + videoId[1];
      }
    }

    if (youtubeVideoId) {
      return makeVideoPreviewLink(
        url,
        "Watch on YouTube",
        caption,
        "https://img.youtube.com/vi/" + youtubeVideoId + "/hqdefault.jpg"
      );
    }

    if (embedUrl && window.location.protocol !== "file:") {
      const iframe = document.createElement("iframe");
      iframe.src = embedUrl;
      iframe.title = caption || "Embedded video";
      iframe.loading = "lazy";
      iframe.referrerPolicy = "strict-origin-when-cross-origin";
      iframe.allowFullscreen = true;
      iframe.allow = "accelerometer; encrypted-media; gyroscope; picture-in-picture";
      return iframe;
    }

    if (embedUrl) {
      return makeVideoPreviewLink(url, "Watch this video online", caption);
    }

    if (/\.(mp4|webm|ogg)$/i.test(parsedUrl.pathname)) {
      const video = document.createElement("video");
      video.src = url;
      video.controls = true;
      video.preload = "metadata";
      video.playsInline = true;
      return video;
    }

    return makeVideoPreviewLink(url, "Open video", caption);
  }

  function makeMediaFigure(media, url, uploaded) {
    const figure = document.createElement("figure");
    figure.className = "post-media-item post-media-item--" + media.kind;
    let element;

    if (media.kind === "image") {
      element = document.createElement("img");
      element.src = url;
      element.alt = media.caption || "Blog image";
      element.loading = "lazy";
      element.decoding = "async";
    } else if (uploaded) {
      element = document.createElement("video");
      element.src = url;
      element.controls = true;
      element.preload = "metadata";
      element.playsInline = true;
    } else {
      element = makeExternalVideo(url, media.caption);
    }

    if (media.caption && element.tagName === "IFRAME") {
      element.title = media.caption;
    }
    figure.appendChild(element);
    if (media.caption) {
      const caption = document.createElement("figcaption");
      caption.textContent = media.caption;
      figure.appendChild(caption);
    }
    return figure;
  }

  function makeMediaLink(media) {
    const figure = document.createElement("figure");
    figure.className = "post-media-item post-media-item--link";
    const link = document.createElement("a");
    link.className = "post-media-link-card";
    link.href = media.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    const hostname = new URL(media.url).hostname;
    const title = document.createElement("span");
    title.className = "post-media-link-title";
    title.textContent = media.caption || hostname;
    const domain = document.createElement("span");
    domain.className = "post-media-link-domain";
    domain.textContent = hostname;
    const arrow = document.createElement("span");
    arrow.className = "post-media-link-arrow";
    arrow.setAttribute("aria-hidden", "true");
    arrow.textContent = "↗";
    link.append(title, domain, arrow);
    figure.appendChild(link);
    return figure;
  }

  function moveMediaFigureContents(target, figure) {
    while (figure.firstChild) {
      target.appendChild(figure.firstChild);
    }
  }

  function makeInlineMedia(media, status) {
    const inlineMedia = document.createElement("span");
    inlineMedia.className = "inline-media-block inline-media-block--" + media.kind
      + " post-media-item post-media-item--" + media.kind;

    if (media.kind === "link") {
      moveMediaFigureContents(inlineMedia, makeMediaLink(media));
      return inlineMedia;
    }
    if (media.source === "url") {
      moveMediaFigureContents(inlineMedia, makeMediaFigure(media, media.url));
      return inlineMedia;
    }

    const placeholder = document.createElement("span");
    placeholder.className = "inline-media-loading";
    placeholder.textContent = "Loading uploaded media...";
    inlineMedia.appendChild(placeholder);
    loadUploadedMedia(media.mediaId).then(function (record) {
      if (!inlineMedia.isConnected) {
        return;
      }
      const url = URL.createObjectURL(record.blob);
      activeObjectUrls.push(url);
      const caption = media.caption || fileDescription({ name: record.name || "" });
      inlineMedia.replaceChildren();
      moveMediaFigureContents(inlineMedia, makeMediaFigure(Object.assign({}, media, { caption: caption }), url, true));
    }).catch(function (error) {
      if (inlineMedia.isConnected) {
        inlineMedia.textContent = "Uploaded media could not be loaded.";
        status.textContent = "Some uploaded media could not be loaded. " + error.message;
      }
    });
    return inlineMedia;
  }

  function renderInlineMediaReferences(content, mediaItems, status) {
    const inlineMediaIds = new Set();
    const items = Array.isArray(mediaItems) ? mediaItems : [];
    Array.from(content.querySelectorAll("span[data-media-id]")).forEach(function (marker) {
      const media = items.find(function (item) { return item.id === marker.dataset.mediaId; });
      if (!media) {
        marker.remove();
        return;
      }

      inlineMediaIds.add(media.id);
      marker.replaceWith(makeInlineMedia(media, status));
    });
    return inlineMediaIds;
  }

  function appendTextWithLinks(container, text) {
    const urlPattern = /https?:\/\/[^\s]+/g;
    let offset = 0;
    let match;

    while ((match = urlPattern.exec(text)) !== null) {
      let url = match[0];
      let punctuation = "";
      while (/[.,;:!?)]$/.test(url)) {
        punctuation = url.slice(-1) + punctuation;
        url = url.slice(0, -1);
      }

      container.appendChild(document.createTextNode(text.slice(offset, match.index)));
      if (isSafeUrl(url)) {
        const link = document.createElement("a");
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = url;
        container.appendChild(link);
      } else {
        container.appendChild(document.createTextNode(url));
      }
      container.appendChild(document.createTextNode(punctuation));
      offset = match.index + match[0].length;
    }

    container.appendChild(document.createTextNode(text.slice(offset)));
  }

  function makePostMedia(post, status, inlineMediaIds) {
    const container = document.createElement("div");
    container.className = "post-media";
    const mediaItems = (Array.isArray(post.media) ? post.media : []).filter(function (media) {
      return !inlineMediaIds.has(media.id);
    });
    container.hidden = mediaItems.length === 0;
    if (mediaItems.length === 1 && mediaItems[0].kind === "image") {
      container.classList.add("post-media--single-image");
    }

    mediaItems.forEach(function (media) {
      if (media.kind === "link") {
        container.appendChild(makeMediaLink(media));
        return;
      }
      if (media.source === "url") {
        container.appendChild(makeMediaFigure(media, media.url));
        return;
      }

      const placeholder = document.createElement("figure");
      placeholder.className = "post-media-item post-media-item--" + media.kind;
      placeholder.textContent = "Loading uploaded media...";
      container.appendChild(placeholder);
      loadUploadedMedia(media.mediaId).then(function (record) {
        if (!placeholder.isConnected) {
          return;
        }
        const url = URL.createObjectURL(record.blob);
        activeObjectUrls.push(url);
        const caption = media.caption || fileDescription({ name: record.name || "" });
        placeholder.replaceWith(makeMediaFigure(Object.assign({}, media, { caption: caption }), url, true));
      }).catch(function (error) {
        if (placeholder.isConnected) {
          placeholder.textContent = "Uploaded media could not be loaded.";
          status.textContent = "Some uploaded media could not be loaded. " + error.message;
        }
      });
    });

    return container;
  }

  function makeXShareUrl(post) {
    const shareUrl = new URL("blogpost.html", window.location.href);
    shareUrl.searchParams.set("post", post.id);
    shareUrl.hash = "post-" + encodeURIComponent(post.id);

    const intentUrl = new URL("https://x.com/intent/post");
    intentUrl.searchParams.set("text", post.title + " — " + post.excerpt);
    if (shareUrl.protocol === "http:" || shareUrl.protocol === "https:") {
      intentUrl.searchParams.set("url", shareUrl.href);
    }
    return intentUrl.href;
  }

  function makePostCard(post, engagementData, onDelete, onLike, onComment) {
    const article = document.createElement("article");
    article.className = "post-card";
    article.id = "post-" + post.id;

    const meta = document.createElement("div");
    meta.className = "post-card-meta";
    const category = document.createElement("span");
    category.className = "post-category";
    category.textContent = post.category;
    const date = document.createElement("time");
    date.dateTime = post.createdAt;
    date.textContent = new Intl.DateTimeFormat(undefined, { dateStyle: "long" }).format(new Date(post.createdAt));
    meta.append(category, date);

    const title = document.createElement("h2");
    title.textContent = post.title;
    const excerpt = document.createElement("p");
    excerpt.className = "post-excerpt";
    excerpt.textContent = post.excerpt;
    const content = document.createElement("div");
    content.className = "post-content";
    if (post.contentHtml) {
      content.innerHTML = sanitizeRichHtml(post.contentHtml);
    } else {
      appendTextWithLinks(content, post.content);
    }
    const status = document.getElementById("posts-status");
    const inlineMediaIds = renderInlineMediaReferences(content, post.media, status);
    const media = makePostMedia(post, status, inlineMediaIds);
    const author = document.createElement("p");
    author.className = "post-author";
    author.textContent = "Written by " + post.author;
    const actions = document.createElement("div");
    actions.className = "post-card-actions";
    const editLink = document.createElement("a");
    editLink.className = "post-edit-link";
    editLink.href = "compose.html?edit=" + encodeURIComponent(post.id);
    editLink.setAttribute("aria-label", "Edit " + post.title);
    editLink.textContent = "Edit blog";
    const deleteButton = document.createElement("button");
    deleteButton.className = "post-delete-button";
    deleteButton.type = "button";
    deleteButton.textContent = "Delete blog";
    deleteButton.setAttribute("aria-label", "Delete " + post.title);
    deleteButton.addEventListener("click", function () {
      onDelete(post, deleteButton);
    });
    actions.append(editLink, deleteButton);

    const engagementActions = document.createElement("div");
    engagementActions.className = "post-engagement-actions";
    const likeButton = document.createElement("button");
    likeButton.className = "post-like-button";
    likeButton.type = "button";
    const liked = engagementData !== null && engagementData.likes[post.id] === true;
    likeButton.setAttribute("aria-pressed", String(liked));
    likeButton.disabled = engagementData === null;
    const likeLabel = document.createElement("span");
    likeLabel.textContent = liked ? "♥ Liked" : "♡ Like";
    const likeCount = document.createElement("span");
    const count = liked ? 1 : 0;
    likeCount.textContent = count + (count === 1 ? " like" : " likes");
    likeButton.append(likeLabel, likeCount);
    likeButton.addEventListener("click", function () {
      onLike(post, likeButton, likeLabel, likeCount);
    });

    const shareButton = document.createElement("a");
    shareButton.className = "post-share-button";
    shareButton.href = makeXShareUrl(post);
    shareButton.target = "_blank";
    shareButton.rel = "noopener noreferrer";
    shareButton.textContent = "Share on X";
    engagementActions.append(likeButton, shareButton);

    const comments = engagementData === null ? [] : engagementData.comments[post.id] || [];
    const commentsDetails = document.createElement("details");
    commentsDetails.className = "post-comments";
    const commentsSummary = document.createElement("summary");
    commentsSummary.textContent = engagementData === null ? "Comments unavailable" : "Comments (" + comments.length + ")";
    commentsDetails.appendChild(commentsSummary);
    const commentsList = document.createElement("div");
    commentsList.className = "post-comments-list";
    comments.forEach(function (comment) {
      const commentElement = document.createElement("article");
      commentElement.className = "post-comment";
      const commentHeader = document.createElement("div");
      commentHeader.className = "post-comment-header";
      const commentAuthor = document.createElement("strong");
      commentAuthor.textContent = comment.name;
      const commentDate = document.createElement("time");
      commentDate.dateTime = comment.createdAt;
      commentDate.textContent = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(comment.createdAt));
      const commentText = document.createElement("p");
      commentText.textContent = comment.text;
      commentHeader.append(commentAuthor, commentDate);
      commentElement.append(commentHeader, commentText);
      commentsList.appendChild(commentElement);
    });
    if (comments.length === 0 && engagementData !== null) {
      const emptyComments = document.createElement("p");
      emptyComments.className = "post-comments-empty";
      emptyComments.textContent = "No comments yet. Start the conversation.";
      commentsList.appendChild(emptyComments);
    }

    const commentForm = document.createElement("form");
    commentForm.className = "post-comment-form";
    const nameLabel = document.createElement("label");
    nameLabel.textContent = "Name (optional)";
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.name = "commentAuthor";
    nameInput.maxLength = 60;
    nameInput.placeholder = "Your name";
    nameLabel.appendChild(nameInput);
    const textLabel = document.createElement("label");
    textLabel.textContent = "Your comment";
    const textInput = document.createElement("textarea");
    textInput.name = "commentText";
    textInput.maxLength = 1000;
    textInput.rows = 3;
    textInput.placeholder = "Add to the conversation...";
    textInput.required = true;
    textLabel.appendChild(textInput);
    const commentSubmit = document.createElement("button");
    commentSubmit.className = "post-comment-submit";
    commentSubmit.type = "submit";
    commentSubmit.textContent = "Post comment";
    commentSubmit.disabled = engagementData === null;
    commentForm.append(nameLabel, textLabel, commentSubmit);
    commentForm.addEventListener("submit", function (event) {
      event.preventDefault();
      if (onComment(post, nameInput.value.trim() || "Guest", textInput.value.trim())) {
        textInput.value = "";
      }
    });
    commentsDetails.append(commentsList, commentForm);

    article.append(meta, title, excerpt, media, content, engagementActions, commentsDetails, author, actions);
    return article;
  }

  function showPosts() {
    const list = document.getElementById("posts-list");
    if (!list) {
      return;
    }

    const status = document.getElementById("posts-status");
    const count = document.getElementById("posts-count");
    const empty = document.getElementById("empty-posts");
    const search = document.getElementById("post-search");
    const categoryFilter = document.getElementById("category-filter");
    const emptyTitle = document.getElementById("empty-title");
    const emptyDescription = document.getElementById("empty-description");
    const params = new URLSearchParams(window.location.search);
    const notice = document.getElementById("published-notice");
    window.addEventListener("pagehide", function () {
      activeObjectUrls.forEach(function (url) { URL.revokeObjectURL(url); });
      activeObjectUrls.length = 0;
    });

    if (params.get("published") === "1") {
      notice.hidden = false;
      const publishMessages = ["Your blog is published. Thanks for sharing your words."];
      if (params.get("draftCleanup") === "failed") {
        publishMessages.push("The saved draft could not be cleared from this device.");
      }
      if (params.get("mediaCleanup") === "failed") {
        publishMessages.push("Some unreferenced uploaded files could not be cleared from this browser.");
      }
      notice.textContent = publishMessages.join(" ");
    } else if (params.get("updated") === "1") {
      notice.hidden = false;
      notice.textContent = params.get("mediaCleanup") === "failed"
        ? "Your changes were saved, but removed uploaded files could not be cleared from this browser."
        : "Your changes have been saved.";
    }

    let posts;
    try {
      posts = getBlogPosts().sort(function (first, second) {
        return Date.parse(second.createdAt) - Date.parse(first.createdAt);
      });
    } catch (error) {
      status.textContent = "Blogs could not be loaded. " + error.message;
      count.textContent = "";
      empty.hidden = true;
      return;
    }

    let engagementData = null;
    let engagementError = "";
    try {
      engagementData = getEngagementData();
    } catch (error) {
      engagementError = "Likes and comments could not be loaded. " + error.message;
    }

    function toggleLike(post, button, label, countLabel) {
      if (engagementData === null) {
        return;
      }

      const wasLiked = engagementData.likes[post.id] === true;
      if (wasLiked) {
        delete engagementData.likes[post.id];
      } else {
        engagementData.likes[post.id] = true;
      }
      try {
        saveEngagementData(engagementData);
      } catch (error) {
        if (wasLiked) {
          engagementData.likes[post.id] = true;
        } else {
          delete engagementData.likes[post.id];
        }
        status.textContent = "Your like could not be saved on this device. " + error.message;
        return;
      }

      const liked = !wasLiked;
      button.setAttribute("aria-pressed", String(liked));
      label.textContent = liked ? "♥ Liked" : "♡ Like";
      countLabel.textContent = (liked ? "1 like" : "0 likes");
      status.textContent = "";
    }

    function addComment(post, name, text) {
      if (engagementData === null) {
        status.textContent = engagementError;
        return false;
      }
      if (!text || text.length > 1000 || name.length > 60) {
        status.textContent = "Comments must be between 1 and 1,000 characters; names can be up to 60 characters.";
        return false;
      }

      const comments = engagementData.comments[post.id] || [];
      const comment = {
        id: createId(),
        name: name,
        text: text,
        createdAt: new Date().toISOString()
      };
      engagementData.comments[post.id] = comments.concat(comment);
      try {
        saveEngagementData(engagementData);
      } catch (error) {
        if (comments.length === 0) {
          delete engagementData.comments[post.id];
        } else {
          engagementData.comments[post.id] = comments;
        }
        status.textContent = "Your comment could not be saved on this device. " + error.message;
        return false;
      }

      render();
      const updatedComments = document.getElementById("post-" + post.id);
      if (updatedComments) {
        const details = updatedComments.querySelector(".post-comments");
        if (details) {
          details.open = true;
        }
      }
      status.textContent = "Your comment was saved on this device.";
      return true;
    }

    async function deletePost(post, button) {
      if (!window.confirm('Delete "' + post.title + '"? This action cannot be undone.')) {
        return;
      }

      button.disabled = true;
      status.textContent = "Deleting your blog...";
      let nextPosts;
      try {
        const latestPosts = getBlogPosts();
        if (!latestPosts.some(function (savedPost) { return savedPost.id === post.id; })) {
          throw new Error("This blog is no longer in saved posts.");
        }
        nextPosts = latestPosts.filter(function (savedPost) { return savedPost.id !== post.id; });
        window.localStorage.setItem(storageKey, JSON.stringify(nextPosts));
      } catch (error) {
        status.textContent = "Your blog could not be deleted. " + error.message;
        button.disabled = false;
        return;
      }

      let engagementCleanupError = "";
      if (engagementData !== null) {
        const liked = engagementData.likes[post.id];
        const comments = engagementData.comments[post.id];
        delete engagementData.likes[post.id];
        delete engagementData.comments[post.id];
        try {
          saveEngagementData(engagementData);
        } catch (error) {
          if (liked !== undefined) {
            engagementData.likes[post.id] = liked;
          }
          if (comments !== undefined) {
            engagementData.comments[post.id] = comments;
          }
          engagementCleanupError = " Its saved likes and comments could not be cleared. " + error.message;
        }
      }
      posts = nextPosts.sort(function (first, second) {
        return Date.parse(second.createdAt) - Date.parse(first.createdAt);
      });
      render();
      status.textContent = "Your blog was deleted." + engagementCleanupError;

      const uploadedMediaIds = Array.from(new Set((post.media || []).filter(function (media) {
        return media.source === "upload";
      }).map(function (media) { return media.mediaId; }))).filter(function (mediaId) {
        return !posts.some(function (savedPost) {
          return Array.isArray(savedPost.media) && savedPost.media.some(function (media) {
            return media.source === "upload" && media.mediaId === mediaId;
          });
        });
      });
      try {
        await removeUploadedMedia(uploadedMediaIds);
      } catch (error) {
        status.textContent = "Your blog was deleted, but its unshared uploaded media could not be removed from this browser. " + error.message;
      }
    }

    function render() {
      const query = search.value.trim().toLocaleLowerCase();
      const selectedCategory = categoryFilter.value;
      const filtered = posts.filter(function (post) {
        const searchable = [post.title, post.excerpt, post.content, post.author].join(" ").toLocaleLowerCase();
        return (!selectedCategory || post.category === selectedCategory) && (!query || searchable.includes(query));
      });

      status.textContent = engagementData === null ? engagementError : "";
      activeObjectUrls.forEach(function (url) { URL.revokeObjectURL(url); });
      activeObjectUrls.length = 0;
      list.replaceChildren();
      filtered.forEach(function (post) {
        list.appendChild(makePostCard(post, engagementData, deletePost, toggleLike, addComment));
      });
      count.textContent = filtered.length + (filtered.length === 1 ? " story" : " stories");
      empty.hidden = filtered.length > 0;

      if (posts.length === 0) {
        emptyTitle.textContent = "Your first story belongs here.";
        emptyDescription.textContent = "There are no blogs yet. Start with a thought and publish your first one.";
      } else {
        emptyTitle.textContent = "No stories found.";
        emptyDescription.textContent = "Try another search or subject, or write a new story of your own.";
      }
    }

    search.addEventListener("input", render);
    categoryFilter.addEventListener("change", render);
    render();
    const sharedPost = params.get("post");
    if (sharedPost) {
      const target = document.getElementById("post-" + sharedPost);
      if (target) {
        window.requestAnimationFrame(function () { target.scrollIntoView({ behavior: "smooth", block: "start" }); });
      }
    }
  }

  showComposer();
  showPosts();
}());
