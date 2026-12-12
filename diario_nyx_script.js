(() => {
  'use strict';

  const SUPABASE_URL = 'https://otzgyskmcybghnnuvxko.supabase.co';
  const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_fn16vRwKf19PDuY1pHV3HA_jERcxA4F';
  const STORAGE_BUCKET = 'diary-photos';
  const LEGACY_DB_NAME = 'nyx-chavelier-diario';
  const LEGACY_STORE = 'pages';
  const MAX_IMAGES = 10;
  const months = ['Gennaio','Febbraio','Marzo','Aprile','Maggio','Giugno','Luglio','Agosto','Settembre','Ottobre','Novembre','Dicembre'];
  const $ = id => document.getElementById(id);

  if (!window.supabase || typeof window.supabase.createClient !== 'function') {
    console.error('La libreria Supabase non è stata caricata.');
    alert('Non è stato possibile caricare Supabase. Ricarica la pagina.');
    return;
  }

  const client = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
  let currentUser = null;
  let entries = [], currentIndex = -1, adminMode = false, currentView = 'diary';
  let currentMonth = new Date().getMonth(), pendingImages = [], selectedEntryId = null;
let isTurning = false, pageFlip = null, syncingBook = false;
let portraitMode = window.matchMedia('(max-width: 650px)').matches;
let portraitPageItems = [];
let currentPortraitPage = 0;

  const imageURLCache = new Map();
  const pageCache = new Map();
  const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const monthName = month => months[Number(month) - 1] || '';
  const formatDate = entry => `${Number(entry.day)} ${monthName(entry.month)}`;
  const sortedEntries = () => [...entries].sort((a,b) => (a.createdAt || 0) - (b.createdAt || 0));
  const ensureImageIds = images => (images || []).map(image => ({...image,id:image.id || crypto.randomUUID()}));
  const isBlob = value => typeof Blob !== 'undefined' && value instanceof Blob;

  const getImageURL = image => {
    if (!image) return '';
    if (image.path) {
      const {data} = client.storage.from(STORAGE_BUCKET).getPublicUrl(image.path);
      return data.publicUrl;
    }
    const blob = isBlob(image) ? image : image.blob;
    if (!blob) return '';
    if (!imageURLCache.has(blob)) imageURLCache.set(blob, URL.createObjectURL(blob));
    return imageURLCache.get(blob);
  };

  const toast = message => {
    const node = $('toast');
    node.textContent = message;
    node.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => node.classList.remove('show'),2800);
  };

  const loadPages = async () => {
    const {data,error} = await client.from('diary_entries').select('*').order('created_at',{ascending:true});
    if (error) throw error;
    return (data || []).map(row => ({
      id:row.id,
      ownerId:row.owner_id,
      title:row.title || '',
      day:Number(row.day),
      month:Number(row.month),
      place:row.place || '',
      body:row.body || '',
      contentBlocks:Array.isArray(row.content_blocks) ? row.content_blocks : [],
      images:Array.isArray(row.images) ? row.images : [],
      createdAt:row.created_at ? new Date(row.created_at).getTime() : 0,
      updatedAt:row.updated_at ? new Date(row.updated_at).getTime() : 0
    }));
  };

  const loadLegacyPages = () => new Promise((resolve,reject) => {
    if (!('indexedDB' in window)) return resolve([]);
    const request = indexedDB.open(LEGACY_DB_NAME,1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(LEGACY_STORE)) database.createObjectStore(LEGACY_STORE,{keyPath:'id'});
    };
    request.onsuccess = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(LEGACY_STORE)) {
        database.close();
        resolve([]);
        return;
      }
      const transaction = database.transaction(LEGACY_STORE,'readonly');
      const getAll = transaction.objectStore(LEGACY_STORE).getAll();
      getAll.onsuccess = () => { const result = getAll.result || []; database.close(); resolve(result); };
      getAll.onerror = () => { const error = getAll.error; database.close(); reject(error); };
    };
    request.onerror = () => reject(request.error);
  });

  const validUUID = value => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''));
  const safeExtension = image => {
    const name = String(image.name || '');
    const match = name.match(/\.([a-z0-9]{2,5})$/i);
    if (match) return match[1].toLowerCase();
    const mime = String(image.type || '').toLowerCase();
    if (mime === 'image/jpeg') return 'jpg';
    if (mime === 'image/svg+xml') return 'svg';
    return mime.startsWith('image/') ? mime.split('/')[1].replace(/[^a-z0-9]/g,'') || 'img' : 'img';
  };

  const uploadPendingImages = async (entryId,images) => {
    const uploaded = [];
    const newlyUploadedPaths = [];
    try {
      for (const image of images || []) {
        if (image.path) {
          uploaded.push({id:image.id || crypto.randomUUID(),name:image.name || 'fotografia',type:image.type || 'image/jpeg',path:image.path});
          continue;
        }
        const blob = image.blob || image.file || (isBlob(image) ? image : null);
        if (!blob) throw new Error(`La fotografia ${image.name || ''} non contiene un file valido.`);
        const id = image.id || crypto.randomUUID();
        const type = image.type || blob.type || 'image/jpeg';
        const extension = safeExtension({...image,type});
        const path = `${currentUser.id}/${entryId}/${id}-${crypto.randomUUID()}.${extension}`;
        const {error} = await client.storage.from(STORAGE_BUCKET).upload(path,blob,{
          cacheControl:'3600',
          contentType:type,
          upsert:false
        });
        if (error) throw error;
        newlyUploadedPaths.push(path);
        uploaded.push({id,name:image.name || 'fotografia',type,path});
      }
      return {images:uploaded,newlyUploadedPaths};
    } catch (error) {
      if (newlyUploadedPaths.length) {
        await client.storage.from(STORAGE_BUCKET).remove(newlyUploadedPaths).catch(() => {});
      }
      throw error;
    }
  };

  const removeStorageImages = async paths => {
    const uniquePaths = [...new Set((paths || []).filter(Boolean))];
    if (!uniquePaths.length) return;
    const {error} = await client.storage.from(STORAGE_BUCKET).remove(uniquePaths);
    if (error) throw error;
  };

  const savePage = async page => {
    if (!currentUser) throw new Error('Devi accedere come amministratore per salvare una pagina.');
    const previous = entries.find(item => item.id === page.id);
    const {images,newlyUploadedPaths} = await uploadPendingImages(page.id,page.images || []);
    const createdAt = page.createdAt || previous?.createdAt || Date.now();
    const updatedAt = Date.now();
    const row = {
      id:page.id,
      owner_id:currentUser.id,
      title:String(page.title || ''),
      day:Number(page.day),
      month:Number(page.month),
      place:String(page.place || ''),
      body:String(page.body || ''),
      content_blocks:Array.isArray(page.contentBlocks) ? page.contentBlocks : [],
      images,
      created_at:new Date(createdAt).toISOString(),
      updated_at:new Date(updatedAt).toISOString()
    };
    const {error} = await client.from('diary_entries').upsert(row,{onConflict:'id'});
    if (error) {
      if (newlyUploadedPaths.length) await removeStorageImages(newlyUploadedPaths).catch(() => {});
      throw error;
    }
    const retainedPaths = new Set(images.map(image => image.path).filter(Boolean));
    const removedPaths = (previous?.images || []).map(image => image.path).filter(path => path && !retainedPaths.has(path));
    if (removedPaths.length) await removeStorageImages(removedPaths).catch(error => console.warn('Alcune vecchie fotografie non sono state eliminate:',error));
  };

  const deletePage = async entry => {
    const {error} = await client.from('diary_entries').delete().eq('id',entry.id);
    if (error) throw error;
    const paths = (entry.images || []).map(image => image.path).filter(Boolean);
    if (paths.length) await removeStorageImages(paths).catch(error => console.warn('La pagina è stata eliminata, ma alcune fotografie sono rimaste nello Storage:',error));
  };

  const migrateLegacyPages = async () => {
    if (!currentUser) return;
    const flag = `nyx-supabase-migration-v1-${currentUser.id}`;
    if (localStorage.getItem(flag)) return;
    let legacyPages = [];
    try { legacyPages = await loadLegacyPages(); }
    catch (error) { console.warn('Archivio locale non leggibile:',error); return; }
    if (!legacyPages.length) {
      localStorage.setItem(flag,'empty');
      return;
    }
    const serverIds = new Set(entries.map(entry => entry.id));
    const candidates = legacyPages.filter(page => validUUID(page.id) && !serverIds.has(page.id));
    if (!candidates.length) {
      localStorage.setItem(flag,'done');
      return;
    }
    const proceed = confirm(`Ho trovato ${candidates.length} pagine salvate nel vecchio diario di questo browser. Vuoi trasferirle su Supabase? Le copie locali non verranno cancellate.`);
    if (!proceed) {
      localStorage.setItem(flag,'skipped');
      toast('Migrazione locale rimandata. Puoi usare “Importa copia” quando vuoi.');
      return;
    }
    try {
      for (const raw of candidates) {
        const page = {
          id:raw.id,
          title:raw.title || '',
          day:Number(raw.day),
          month:Number(raw.month),
          place:raw.place || '',
          body:raw.body || '',
          contentBlocks:Array.isArray(raw.contentBlocks) ? raw.contentBlocks : [{type:'text',text:String(raw.body || '')}],
          images:ensureImageIds(raw.images || []),
          createdAt:raw.createdAt || Date.now(),
          updatedAt:raw.updatedAt || Date.now()
        };
        await savePage(page);
      }
      entries = await loadPages();
      pageCache.clear();
      localStorage.setItem(flag,'done');
      toast(`Trasferite ${candidates.length} pagine dal vecchio diario.`);
    } catch (error) {
      console.error('Migrazione del vecchio diario non riuscita:',error);
      toast('Migrazione interrotta. Le copie locali sono rimaste intatte; puoi riprovare o importare un backup.');
    }
  };

  const setView = view => {
    currentView = view;
    document.querySelectorAll('[data-view]').forEach(button => button.classList.toggle('active',button.dataset.view === view));
    $('diaryView').hidden = view !== 'diary';
    $('calendarView').classList.toggle('active',view === 'calendar');
    $('albumView').classList.toggle('active',view === 'album');
    if (view === 'calendar') renderCalendar();
    if (view === 'album') renderAlbum();
  };

  const getEntryBlocks = entry => Array.isArray(entry.contentBlocks)
    ? entry.contentBlocks
    : [{type:'text',text:String(entry.body || '')}];

  const pageMetrics = (entry,first) => {
    const rect = $('bookPages').getBoundingClientRect();
    const width = Math.max(150,Math.round((rect.width || 1000) / (portraitMode ? 1 : 2)));
    const height = Math.max(500,Math.round(rect.height || 620));
    const shell = document.createElement('section');
    shell.className = 'paper right-page';
    shell.style.cssText = `position:fixed;left:-20000px;top:0;width:${width}px;height:${height}px;min-height:0;visibility:hidden;pointer-events:none;`;
    const inner = document.createElement('div');
    inner.className = 'right-page-inner';
    if (first) {
      inner.innerHTML = `<div class="leaf-top"><span>Diario di Nyx Chavelier</span><span>Pagina 01</span></div><div class="right-heading"><div class="right-kicker">${escapeHTML(formatDate(entry))}</div><h2>${escapeHTML(entry.title || 'Senza titolo')}</h2><div class="right-meta"><span>${escapeHTML(formatDate(entry))}</span>${entry.place ? `<span>${escapeHTML(entry.place)}</span>` : ''}</div></div><div class="diary-text first-story-page"></div><div class="right-footer"><span>Annotato da Nyx Chavelier</span><span class="flourish">✧</span></div>`;
    } else {
      inner.innerHTML = `<div class="leaf-top"><span>Diario di Nyx Chavelier</span><span>Continua</span></div><div class="continuation-heading"><strong>${escapeHTML(entry.title || 'Senza titolo')}</strong><span>Continua</span></div><div class="diary-text continued"></div><div class="right-footer"><span>Annotato da Nyx Chavelier</span><span class="flourish">✧</span></div>`;
    }
    shell.appendChild(inner);
    document.body.appendChild(shell);
    const body = shell.querySelector('.diary-text');
    const result = {width:body.clientWidth || width - 92,height:Math.max(150,body.clientHeight || (first ? 345 : 425))};
    shell.remove();
    return result;
  };

  const imageIndexById = (entry,id) => (entry.images || []).findIndex(image => image.id === id);

  const makeScratch = (metrics,continued) => {
    const scratch = document.createElement('div');
    scratch.className = `diary-text${continued ? ' continued' : ''}`;
    scratch.style.cssText = `position:fixed;left:-20000px;top:0;width:${metrics.width}px;height:${metrics.height}px;min-height:0;max-height:${metrics.height}px;overflow:hidden;visibility:hidden;`;
    document.body.appendChild(scratch);
    return scratch;
  };

  const paginateEntry = entry => {
    const rect = $('bookPages').getBoundingClientRect();
    const cacheKey = `${entry.id}|${entry.updatedAt || entry.createdAt || 0}|${Math.round(rect.width)}|${Math.round(rect.height)}`;
    if (pageCache.has(cacheKey)) return pageCache.get(cacheKey);
    const firstMetrics = pageMetrics(entry,true);
    const continuedMetrics = pageMetrics(entry,false);
    let pageNumber = 0;
    let current = [];
    let scratch = makeScratch(firstMetrics,false);
    const pages = [];
    const metricFor = () => pageNumber === 0 ? firstMetrics : continuedMetrics;
    const resetScratch = () => { scratch.remove(); scratch = makeScratch(metricFor(),pageNumber > 0); };
    const finishPage = () => { if (current.length) pages.push(current); current = []; pageNumber++; resetScratch(); };
    const textNode = (text,continued) => {
      const paragraph = document.createElement('p');
      if (continued) paragraph.className = 'continued-paragraph';
      paragraph.textContent = text;
      return paragraph;
    };
    const addText = rawText => {
      const paragraphs = String(rawText || '').replace(/\r/g,'').split(/\n\s*\n/);
      for (const rawParagraph of paragraphs) {
        const paragraphText = rawParagraph.replace(/\n/g,' ').trim();
        if (!paragraphText) continue;
        const words = paragraphText.split(/\s+/);
        let built = '';
        let continued = pageNumber > 0;
        let paragraph = textNode('',continued);
        scratch.appendChild(paragraph);
        for (const word of words) {
          const candidate = built ? `${built} ${word}` : word;
          paragraph.textContent = candidate;
          if (scratch.scrollHeight > metricFor().height + 1 && built) {
            paragraph.textContent = built;
            current.push({type:'text',text:built,continued});
            finishPage();
            built = word;
            continued = true;
            paragraph = textNode(built,true);
            scratch.appendChild(paragraph);
          } else if (scratch.scrollHeight > metricFor().height + 1 && !built && current.length) {
            paragraph.remove();
            finishPage();
            built = word;
            continued = true;
            paragraph = textNode(built,true);
            scratch.appendChild(paragraph);
          } else built = candidate;
        }
        if (built) current.push({type:'text',text:built,continued});
      }
    };
    const addImage = imageId => {
      const image = (entry.images || []).find(item => item.id === imageId);
      if (!image) return;
      const figure = document.createElement('figure');
      figure.className = 'diary-inline-photo';
      const img = document.createElement('img');
      img.src = getImageURL(image);
      img.alt = 'Fotografia del diario';
      figure.appendChild(img);
      scratch.appendChild(figure);
      if (scratch.scrollHeight > metricFor().height + 1 && current.length) {
        figure.remove();
        finishPage();
        scratch.appendChild(figure);
      }
      current.push({type:'image',imageId});
    };
    for (const block of getEntryBlocks(entry)) {
      if (block.type === 'image') addImage(block.imageId);
      else addText(block.text || '');
    }
    if (current.length || !pages.length) pages.push(current);
    scratch.remove();
    pages.forEach((blocks,index) => {
      const metrics = index === 0 ? firstMetrics : continuedMetrics;
      const check = makeScratch(metrics,index > 0);
      blocks.forEach(block => {
        if (block.type === 'image') {
          const figure = document.createElement('figure');
          figure.className = 'diary-inline-photo';
          check.appendChild(figure);
        } else {
          const paragraph = document.createElement('p');
          if (block.continued) paragraph.className = 'continued-paragraph';
          paragraph.textContent = block.text;
          check.appendChild(paragraph);
        }
      });
      blocks.dense = check.scrollHeight >= metrics.height * .86;
      check.remove();
    });
    pageCache.set(cacheKey,pages);
    return pages;
  };

  const pageBlockMarkup = (entry,page,entryIndex) => (page || []).map(block => {
    if (block.type === 'image') {
      const imageIndex = imageIndexById(entry,block.imageId);
      const image = imageIndex >= 0 ? entry.images[imageIndex] : null;
      if (!image) return '';
      return `<figure class="diary-inline-photo"><img src="${escapeHTML(getImageURL(image))}" data-photo="${entryIndex}:${imageIndex}" alt="Fotografia del diario"></figure>`;
    }
    return `<p class="${block.continued ? 'continued-paragraph' : ''}">${escapeHTML(block.text).replace(/\n/g,'<br>')}</p>`;
  }).join('');

  const storyPageMarkup = (entry,page,pageIndex,entryIndex) => {
    if (!page) return `<div class="page-blank"><div><span>✧</span>La pagina attende il prossimo ricordo.</div></div>`;
    const first = pageIndex === 0;
    const header = first
      ? `<div class="right-heading"><div class="right-kicker">${escapeHTML(formatDate(entry))}</div><h2>${escapeHTML(entry.title || 'Senza titolo')}</h2><div class="right-meta"><span>${escapeHTML(formatDate(entry))}</span>${entry.place ? `<span>${escapeHTML(entry.place)}</span>` : ''}</div></div>`
      : `<div class="continuation-heading"><strong>${escapeHTML(entry.title || 'Senza titolo')}</strong><span>Continua · ${String(pageIndex+1).padStart(2,'0')}</span></div>`;
    return `<div class="right-page-inner"><div class="leaf-top"><span>Diario di Nyx Chavelier</span><span>Pagina ${String(pageIndex+1).padStart(2,'0')}</span></div>${header}<div class="diary-text ${first ? 'first-story-page' : 'continued'} ${page.dense ? 'dense' : ''}">${pageBlockMarkup(entry,page,entryIndex)}</div><div class="right-footer"><span>Annotato da Nyx Chavelier</span><span class="flourish">✧</span></div></div>`;
  };

  const leftPageMarkup = spread => {
    const entry = spread.entry;
    if (spread.leftPage) return `<div class="left-writing-inner">${storyPageMarkup(entry,spread.leftPage,spread.leftPageIndex,spread.entryIndex)}</div>`;
    const legacyImages = (!Array.isArray(entry.contentBlocks) || entry.legacyGallery) ? (entry.images || []).slice(0,2) : [];
    const photoMarkup = legacyImages.length
      ? `<div class="photo-board ${legacyImages.length === 1 ? 'single' : ''}">${legacyImages.map((image,i) => `<figure class="book-photo"><img src="${escapeHTML(getImageURL(image))}" data-photo="${spread.entryIndex}:${i}" alt="Fotografia del diario"></figure>`).join('')}</div>`
      : `<div class="cover-ornament">✧</div>`;
    return `<div class="left-cover-inner"><div class="leaf-top"><span>Diario personale</span><span>${String(spread.entryIndex+1).padStart(2,'0')}</span></div>${photoMarkup}<h2>${escapeHTML(entry.title || 'Un ricordo')}</h2><p class="cover-date">${escapeHTML(formatDate(entry))}</p>${entry.place ? `<p class="cover-place">${escapeHTML(entry.place)}</p>` : ''}<div class="left-divider">❦</div><p class="cover-note">Queste pagine custodiscono un altro frammento della storia di Nyx Chavelier.</p><div class="left-signature">Nyx Chavelier</div><div class="page-number">✦</div></div>`;
  };

  const buildBookSpreads = () => {
    const spreads = [];
    sortedEntries().forEach((entry,entryIndex) => {
      const pages = paginateEntry(entry);
      const count = Math.max(1,pages.length);
      spreads.push({entry,entryIndex,spreadIndex:0,leftPage:null,leftPageIndex:-1,rightPage:pages[0],rightPageIndex:0,pageCount:count});
      for (let i=1;i<count;i+=2) spreads.push({entry,entryIndex,spreadIndex:Math.ceil(i/2),leftPage:pages[i],leftPageIndex:i,rightPage:pages[i+1] || null,rightPageIndex:i+1,pageCount:count});
    });
    return spreads;
  };

  const renderRightSpreadPage = spread => spread
    ? storyPageMarkup(spread.entry,spread.rightPage,spread.rightPageIndex,spread.entryIndex)
    : `<div class="page-blank"><div><span>✧</span>La pagina attende il prossimo ricordo.</div></div>`;

  const makeFlipPage = (side,html) => {
    const page = document.createElement('div');
    page.className = `my-page paper ${side}-page`;
    page.innerHTML = html;
    return page;
  };

  const buildFlipPages = () => {
    const spreads = buildBookSpreads();
    if (!spreads.length) return [
      makeFlipPage('left',`<div class="left-cover-inner"><div class="leaf-top"><span>Diario personale</span><span>✧</span></div><div class="cover-ornament">N</div><h2>Nyx Chavelier</h2><p class="cover-date">Diario personale</p><div class="left-divider">❦</div><p class="cover-note">Questo libro raccoglierà pensieri, incontri, luoghi e piccoli frammenti di vita.</p><div class="left-signature">Nyx Chavelier</div></div>`),
      makeFlipPage('right',`<div class="right-page-inner"><div class="leaf-top"><span>Diario di Nyx Chavelier</span><span>Pagina —</span></div><div class="right-heading"><div class="right-kicker">Una pagina tutta da scrivere</div><h2>Il silenzio della pagina bianca</h2></div><div class="diary-text"><p>Questo è il tuo spazio, Nyx. Apri il calamaio per scrivere la prima pagina.</p></div><div class="right-footer"><span>Le parole restano.</span><span class="flourish">❦</span></div></div>`)
    ];
    return spreads.flatMap(spread => [makeFlipPage('left',leftPageMarkup(spread)),makeFlipPage('right',renderRightSpreadPage(spread))]);
  };

  const buildPortraitFlipPages = () => {
    const spreads = buildBookSpreads();
    portraitPageItems = [];

    if (!spreads.length) {
        return [
            makeFlipPage('right', `<div class="right-page-inner"><div class="leaf-top"><span>Diario di Nyx Chavelier</span><span>Pagina —</span></div><div class="right-heading"><div class="right-kicker">Una pagina tutta da scrivere</div><h2>Il silenzio della pagina bianca</h2></div><div class="diary-text"><p>Questo è il tuo spazio, Nyx. Apri il calamaio per scrivere la prima pagina.</p></div><div class="right-footer"><span>Le parole restano.</span><span class="flourish">❦</span></div></div>`)
        ];
    }

    const pages = [];

    const addPage = (spread, spreadIndex, kind, pageIndex, side, html) => {
        portraitPageItems.push({
            spreadIndex,
            entry: spread.entry,
            kind,
            pageIndex,
            pageCount: spread.pageCount
        });

        pages.push(makeFlipPage(side, html));
    };

    spreads.forEach((spread, spreadIndex) => {
        if (spread.spreadIndex === 0) {
            addPage(
                spread,
                spreadIndex,
                'cover',
                -1,
                'left',
                leftPageMarkup(spread)
            );
        } else if (spread.leftPage) {
            addPage(
                spread,
                spreadIndex,
                'story',
                spread.leftPageIndex,
                'right',
                storyPageMarkup(
                    spread.entry,
                    spread.leftPage,
                    spread.leftPageIndex,
                    spread.entryIndex
                )
            );
        }

        if (spread.rightPage) {
            addPage(
                spread,
                spreadIndex,
                'story',
                spread.rightPageIndex,
                'right',
                storyPageMarkup(
                    spread.entry,
                    spread.rightPage,
                    spread.rightPageIndex,
                    spread.entryIndex
                )
            );
        }
    });

    return pages;
};

const portraitIndexForSpread = index => {
    const pageIndex = portraitPageItems.findIndex(item => item.spreadIndex === index);
    return pageIndex >= 0 ? pageIndex : 0;
};

const renderCurrentPage = () => {
    const spreads = buildBookSpreads();

    if (!spreads.length) {
        currentIndex = -1;
        $('pageCounter').innerHTML = '<strong>Il diario è ancora intonso</strong>';
        selectedEntryId = null;
    } else if (portraitMode) {
        currentPortraitPage = Math.max(0, Math.min(currentPortraitPage, portraitPageItems.length - 1));

        const item = portraitPageItems[currentPortraitPage];

        if (item) {
            currentIndex = item.spreadIndex;
            selectedEntryId = item.entry.id;

            const label = item.kind === 'cover'
                ? 'Copertina'
                : `Pagina ${String(item.pageIndex + 1).padStart(2, '0')} di ${String(item.pageCount).padStart(2, '0')}`;

            $('pageCounter').innerHTML = `<strong>${label}</strong> · ${escapeHTML(item.entry.title || 'Ricordo')}`;
        } else {
            currentIndex = -1;
            selectedEntryId = null;
        }
    } else {
        currentIndex = Math.max(0, Math.min(currentIndex, spreads.length - 1));

        const spread = spreads[currentIndex];
        const start = spread.spreadIndex === 0 ? 1 : 2 + (spread.spreadIndex - 1) * 2;
        const end = Math.min(spread.pageCount, spread.spreadIndex === 0 ? 1 : start + 1);

        $('pageCounter').innerHTML = `<strong>${start === end ? `Pagina ${String(start).padStart(2, '0')}` : `Pagine ${String(start).padStart(2, '0')}–${String(end).padStart(2, '0')}`}</strong> / ${String(spread.pageCount).padStart(2, '0')} · ${escapeHTML(spread.entry.title || 'Ricordo')}`;

        selectedEntryId = spread.entry.id;
    }

    if (portraitMode) {
        $('prevPage').disabled = currentPortraitPage <= 0 || isTurning;
        $('nextPage').disabled = currentPortraitPage < 0 || currentPortraitPage >= portraitPageItems.length - 1 || isTurning;
    } else {
        $('prevPage').disabled = currentIndex <= 0 || isTurning;
        $('nextPage').disabled = currentIndex < 0 || currentIndex >= spreads.length - 1 || isTurning;
    }

    $('editEntryBtn').disabled = !selectedEntryId;
    $('deleteEntryBtn').disabled = !selectedEntryId;
    $('pageActions').style.display = adminMode && selectedEntryId ? 'flex' : 'none';
};

const refreshBook = (targetIndex = currentIndex) => {
    const root = $('bookPages');
    const nextPortraitMode = window.matchMedia('(max-width: 650px)').matches;

    if (pageFlip && nextPortraitMode !== portraitMode) {
        const parent = root.parentNode;
        const nextSibling = root.nextSibling;

        pageFlip.destroy();
        pageFlip = null;

        if (parent && !root.isConnected) {
            parent.insertBefore(root, nextSibling);
        }

        pageCache.clear();
    }

    portraitMode = nextPortraitMode;

    const spreads = buildBookSpreads();
    const safeIndex = spreads.length
        ? Math.max(0, Math.min(Number(targetIndex) || 0, spreads.length - 1))
        : 0;

    let pages;

    if (portraitMode) {
        pages = buildPortraitFlipPages();
    } else {
        portraitPageItems = [];
        pages = buildFlipPages();
    }

    const startPage = portraitMode
        ? portraitIndexForSpread(safeIndex)
        : safeIndex * 2;

    if (!window.St || typeof St.PageFlip !== 'function') {
        console.error('StPageFlip non è stato caricato. Controlla il percorso di page-flip.browser.js.');
        toast('Motore del libro non trovato: controlla page-flip.browser.js.');
        return;
    }

    syncingBook = true;

    try {
        if (!pageFlip) {
            root.replaceChildren();

            pageFlip = new St.PageFlip(root, {
                width: 500,
                height: 620,
                size: 'stretch',
                minWidth: portraitMode ? 340 : 150,
                maxWidth: 530,
                minHeight: 500,
                maxHeight: 680,
                drawShadow: true,
                maxShadowOpacity: .34,
                flippingTime: 1050,
                usePortrait: portraitMode,
                startPage,
                autoSize: true,
                showCover: false,
                mobileScrollSupport: true,
                swipeDistance: 25,
                clickEventForward: true,
                useMouseEvents: true,
                disableFlipByClick: false
            });

            pageFlip.on('flip', event => {
                if (syncingBook) return;

                const pageNumber = Number(event.data);

                if (!Number.isFinite(pageNumber)) return;

                if (portraitMode) {
                    currentPortraitPage = Math.max(
                        0,
                        Math.min(pageNumber, portraitPageItems.length - 1)
                    );

                    const item = portraitPageItems[currentPortraitPage];
                    currentIndex = item ? item.spreadIndex : -1;
                } else {
                    const count = buildBookSpreads().length;
                    currentIndex = count
                        ? Math.max(0, Math.min(Math.floor(pageNumber / 2), count - 1))
                        : -1;
                }

                isTurning = false;
                root.parentElement.classList.remove('is-turning');
                renderCurrentPage();
            });

            pageFlip.on('changeState',event => {
                if (syncingBook) return;
                isTurning = event.data === 'flipping' || event.data === 'user_fold';
                root.parentElement.classList.toggle('is-turning', isTurning);
                renderCurrentPage();
            });

            pageFlip.loadFromHTML(pages);
        } else {
            pageFlip.updateFromHtml(pages);
            pageFlip.turnToPage(startPage);
        }

        if (portraitMode) {
            currentPortraitPage = startPage;
        }

        currentIndex = spreads.length ? safeIndex : -1;
        isTurning = false;

    } catch (error) {
        console.error('Errore durante l’aggiornamento del libro:', error);
        toast('Non è stato possibile aggiornare le pagine del diario.');
    } finally {
        syncingBook = false;
    }

    renderCurrentPage();
};

const turnTo = targetIndex => {
    const spreads = buildBookSpreads();

    if (!pageFlip || isTurning || targetIndex < 0 || targetIndex >= spreads.length) return;

    if (portraitMode) {
        const targetPage = portraitIndexForSpread(targetIndex);

        syncingBook = true;
        pageFlip.turnToPage(targetPage);

        currentPortraitPage = targetPage;
        currentIndex = targetIndex;

        syncingBook = false;
        renderCurrentPage();
        return;
    }

    if (targetIndex === currentIndex) return;

    if (targetIndex === currentIndex + 1) {
        pageFlip.flipNext('bottom');
    } else if (targetIndex === currentIndex - 1) {
        pageFlip.flipPrev('bottom');
    } else {
        syncingBook = true;
        pageFlip.turnToPage(targetIndex * 2);
        currentIndex = targetIndex;
        syncingBook = false;
        renderCurrentPage();
    }
};

const goToSpread = index => {
    const spreads = buildBookSpreads();

    if (index < 0 || index >= spreads.length) return;

    setView('diary');

    if (!pageFlip) {
        refreshBook(index);
        return;
    }

    const targetPage = portraitMode
        ? portraitIndexForSpread(index)
        : index * 2;

    syncingBook = true;
    pageFlip.turnToPage(targetPage);

    if (portraitMode) {
        currentPortraitPage = targetPage;
    }

    currentIndex = index;
    isTurning = false;
    syncingBook = false;

    renderCurrentPage();
};

  const renderAlbum = () => {
    const photos = [];
    sortedEntries().forEach((entry,index) => (entry.images || []).forEach((image,imageIndex) => photos.push({entry,index,image,imageIndex})));
    $('albumGrid').innerHTML = photos.length
      ? photos.map(({entry,index,image,imageIndex}) => `<figure class="album-item"><img src="${escapeHTML(getImageURL(image))}" data-photo="${index}:${imageIndex}" alt="Fotografia del diario"/><p>${escapeHTML(entry.title || 'Ricordo senza titolo')} · ${escapeHTML(formatDate(entry))}</p></figure>`).join('')
      : `<div class="album-empty"><span>▧</span>Le fotografie che aggiungerai alle pagine del diario appariranno qui.</div>`;
  };

  const renderCalendar = () => {
    $('calendarMonth').textContent = months[currentMonth];
    const year = new Date().getFullYear();
    const offset = (new Date(year,currentMonth,1).getDay()+6)%7;
    const count = new Date(year,currentMonth+1,0).getDate();
    const dayNames = ['Lun','Mar','Mer','Gio','Ven','Sab','Dom'];
    let html = dayNames.map(day => `<div class="calendar-cell day-name">${day}</div>`).join('');
    for (let i=0;i<offset;i++) html += '<div class="calendar-cell"></div>';
    for (let day=1;day<=count;day++) {
      const has = sortedEntries().some(entry => Number(entry.month) === currentMonth+1 && Number(entry.day) === day);
      html += `<div class="calendar-cell ${has ? 'has-entry' : ''}" ${has ? `data-day="${day}" title="Apri pagina del ${day} ${months[currentMonth]}"` : ''}>${day}</div>`;
    }
    $('calendarGrid').innerHTML = html;
  };

  const openModal = id => $(id).classList.add('open');
  const closeModal = id => $(id).classList.remove('open');
  const markerFor = index => `[[FOTO:${index+1}]]`;

  const resetForm = () => {
    $('entryForm').reset();
    $('entryId').value = '';
    $('entryDay').value = new Date().getDate();
    $('entryMonth').value = String(new Date().getMonth()+1);
    $('editorTitle').textContent = 'Scrivi una nuova pagina';
    pendingImages = [];
    $('imagePreviews').innerHTML = '';
    $('uploadNote').textContent = 'Puoi aggiungere fino a 10 fotografie. Appariranno anche nell’album.';
    $('entryImages').disabled = false;
  };

  const renderPreviews = () => {
    $('imagePreviews').innerHTML = pendingImages.map((item,index) => `<div class="image-preview"><img src="${escapeHTML(getImageURL(item))}" alt="Anteprima"><small>Fotografia ${index+1} di ${pendingImages.length}</small><div class="image-preview-actions"><button type="button" data-insert-image="${escapeHTML(item.id)}">Inserisci qui</button><button type="button" class="remove-image" data-remove-image="${index}" aria-label="Rimuovi immagine">×</button></div></div>`).join('');
    const remaining = Math.max(0,MAX_IMAGES-pendingImages.length);
    $('uploadNote').textContent = remaining
      ? `Hai aggiunto ${pendingImages.length} di ${MAX_IMAGES} fotografie. Puoi aggiungerne ancora ${remaining}.`
      : `Hai raggiunto il limite di ${MAX_IMAGES} fotografie per questa giornata.`;
    $('entryImages').disabled = remaining === 0;
  };

  const insertAtCursor = (textarea,text) => {
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? start;
    const before = textarea.value.slice(0,start);
    const after = textarea.value.slice(end);
    const left = before && !before.endsWith('\n') ? '\n\n' : '';
    const right = after && !after.startsWith('\n') ? '\n\n' : '';
    const insert = left+text+right;
    textarea.value = before+insert+after;
    const cursor = before.length+insert.length;
    textarea.focus();
    textarea.setSelectionRange(cursor,cursor);
  };

  const openEditor = entry => {
    resetForm();
    if (entry) {
      $('entryId').value = entry.id;
      $('entryTitle').value = entry.title || '';
      $('entryDay').value = entry.day;
      $('entryMonth').value = String(entry.month);
      $('entryPlace').value = entry.place || '';
      pendingImages = ensureImageIds(entry.images || []);
      if (Array.isArray(entry.contentBlocks)) {
        $('entryBody').value = entry.contentBlocks.map(block => block.type === 'image'
          ? markerFor(Math.max(0,pendingImages.findIndex(image => image.id === block.imageId)))
          : String(block.text || '')).join('');
      } else $('entryBody').value = entry.body || '';
      $('editorTitle').textContent = 'Modifica la pagina';
      renderPreviews();
    }
    openModal('editorModal');
    $('entryTitle').focus();
  };

  const parseEditorBlocks = (text,images) => {
    const blocks = [];
    const used = new Set();
    const regex = /\[\[FOTO:(\d+)\]\]/g;
    let last = 0, match;
    while ((match = regex.exec(text)) !== null) {
      const before = text.slice(last,match.index);
      if (before.trim()) blocks.push({type:'text',text:before});
      const image = images[Number(match[1])-1];
      if (image) { blocks.push({type:'image',imageId:image.id}); used.add(image.id); }
      last = regex.lastIndex;
    }
    const rest = text.slice(last);
    if (rest.trim()) blocks.push({type:'text',text:rest});
    if (!blocks.some(block => block.type === 'text' && block.text.trim())) blocks.unshift({type:'text',text:String(text || '')});
    images.forEach(image => { if (!used.has(image.id)) blocks.push({type:'image',imageId:image.id}); });
    return blocks;
  };

  const toggleAdmin = value => {
    adminMode = value;
    $('app').classList.toggle('admin-mode',adminMode);
    $('custodianLabel').textContent = adminMode ? 'Chiudi il calamaio' : 'Apri il calamaio';
    $('custodianBtn').querySelector('.feather').textContent = adminMode ? '✧' : '✒';
    renderCurrentPage();
  };

  const openLightbox = (src,caption) => {
    $('lightboxImage').src = src;
    $('lightboxCaption').textContent = caption || '';
    $('lightbox').classList.add('open');
  };

  const findImage = (entryIndex,imageIndex) => {
    const entry = sortedEntries()[entryIndex];
    const image = entry?.images?.[imageIndex];
    if (image) openLightbox(getImageURL(image),`${entry.title || 'Ricordo'} · ${formatDate(entry)}`);
  };

  $('custodianBtn').addEventListener('click',async () => {
    if (adminMode) {
      const {error} = await client.auth.signOut();
      if (error) { console.error(error); toast('Non è stato possibile chiudere la sessione.'); return; }
      currentUser = null;
      toggleAdmin(false);
      toast('Il diario è tornato in modalità lettura.');
    } else {
      $('accessEmail').value = '';
      $('accessPassword').value = '';
      openModal('accessModal');
      $('accessEmail').focus();
    }
  });

  $('unlockBtn').addEventListener('click',async () => {
    const email = $('accessEmail').value.trim();
    const password = $('accessPassword').value;
    if (!email || !password) { toast('Inserisci email e password.'); return; }
    $('unlockBtn').disabled = true;
    try {
      const {data,error} = await client.auth.signInWithPassword({email,password});
      if (error) throw error;
      currentUser = data.user;
      closeModal('accessModal');
      toggleAdmin(true);
      entries = await loadPages();
      pageCache.clear();
      refreshBook(Math.max(0,buildBookSpreads().length-1));
      renderCalendar();
      renderAlbum();
      await migrateLegacyPages();
      if (entries.length) refreshBook(Math.max(0,buildBookSpreads().length-1));
      toast('Accesso riuscito. Il calamaio è aperto.');
    } catch (error) {
      console.error('Accesso non riuscito:',error);
      toast('Email o password non corrette, oppure accesso non disponibile.');
      $('accessPassword').select();
    } finally { $('unlockBtn').disabled = false; }
  });

  $('accessPassword').addEventListener('keydown',event => { if (event.key === 'Enter') $('unlockBtn').click(); });
  $('accessEmail').addEventListener('keydown',event => { if (event.key === 'Enter') $('accessPassword').focus(); });
  document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click',() => setView(button.dataset.view)));
  $('newEntryBtn').addEventListener('click',() => openEditor());
$('prevPage').addEventListener('click', () => {
    if (portraitMode) {
        if (pageFlip && !isTurning && currentPortraitPage > 0) {
            pageFlip.flipPrev('bottom');
        }
    } else {
        turnTo(currentIndex - 1);
    }
});

$('nextPage').addEventListener('click', () => {
    if (portraitMode) {
        if (pageFlip && !isTurning && currentPortraitPage < portraitPageItems.length - 1) {
            pageFlip.flipNext('bottom');
        }
    } else {
        turnTo(currentIndex + 1);
    }
});
  $('editEntryBtn').addEventListener('click',() => {
    const entry = entries.find(item => item.id === selectedEntryId);
    if (entry && adminMode) openEditor(entry);
  });

  $('deleteEntryBtn').addEventListener('click',async () => {
    const entry = entries.find(item => item.id === selectedEntryId);
    if (!entry || !adminMode) return;
    if (!confirm(`Vuoi rimuovere definitivamente la pagina “${entry.title || 'Senza titolo'}”?`)) return;
    const deletedIndex = currentIndex;
    try {
      await deletePage(entry);
      entries = await loadPages();
      pageCache.clear();
      const spreads = buildBookSpreads();
      currentIndex = Math.max(0,Math.min(deletedIndex,spreads.length-1));
      refreshBook(currentIndex);
      renderCalendar();
      renderAlbum();
      toast('La pagina è stata rimossa.');
    } catch (error) {
      console.error(error);
      toast('Non è stato possibile rimuovere la pagina.');
    }
  });

  $('entryImages').addEventListener('change',event => {
    const files = [...event.target.files].filter(file => file.type.startsWith('image/'));
    const remaining = MAX_IMAGES-pendingImages.length;
    if (files.length > remaining) toast(`Puoi aggiungere ancora ${remaining} fotografie: il limite è ${MAX_IMAGES}.`);
    files.slice(0,remaining).forEach(file => pendingImages.push({id:crypto.randomUUID(),name:file.name,type:file.type,blob:file}));
    renderPreviews();
    event.target.value = '';
  });

  $('imagePreviews').addEventListener('click',event => {
    const insertButton = event.target.closest('[data-insert-image]');
    if (insertButton) {
      const index = pendingImages.findIndex(item => item.id === insertButton.dataset.insertImage);
      if (index >= 0) { insertAtCursor($('entryBody'),markerFor(index)); toast(`Fotografia ${index+1} inserita nel racconto.`); }
      return;
    }
    const removeButton = event.target.closest('[data-remove-image]');
    if (removeButton) {
      const removedIndex = Number(removeButton.dataset.removeImage);
      const markerNumber = removedIndex+1;
      const regex = /\[\[FOTO:(\d+)\]\]/g;
      $('entryBody').value = $('entryBody').value.replace(regex,(whole,num) => Number(num) === markerNumber ? '' : Number(num) > markerNumber ? `[[FOTO:${Number(num)-1}]]` : whole);
      pendingImages.splice(removedIndex,1);
      renderPreviews();
    }
  });

  $('entryForm').addEventListener('submit',async event => {
    event.preventDefault();
    if (!currentUser) { toast('Accedi prima di salvare una pagina.'); return; }
    const day = Number($('entryDay').value);
    const month = Number($('entryMonth').value);
    const maxDay = month ? new Date(new Date().getFullYear(),month,0).getDate() : 31;
    if (!month || !day || day < 1 || day > maxDay) { toast('Controlla la data inserita.'); return; }
    if (pendingImages.length > MAX_IMAGES) { toast(`Una giornata può contenere al massimo ${MAX_IMAGES} fotografie.`); return; }
    const id = $('entryId').value || crypto.randomUUID();
    const previous = entries.find(item => item.id === id);
    const body = $('entryBody').value.trim();
    if (!body.replace(/\[\[FOTO:\d+\]\]/g,'').trim()) { toast('Scrivi qualcosa prima di conservare la pagina.'); return; }
    const page = {
      id,
      title:$('entryTitle').value.trim(),
      day,
      month,
      place:$('entryPlace').value.trim(),
      body,
      contentBlocks:parseEditorBlocks(body,pendingImages),
      images:pendingImages,
      createdAt:previous?.createdAt || Date.now(),
      updatedAt:Date.now()
    };
    const submitButton = $('entryForm').querySelector('[type="submit"]');
    submitButton.disabled = true;
    try {
      await savePage(page);
      entries = await loadPages();
      pageCache.clear();
      const spreads = buildBookSpreads();
      currentIndex = spreads.findIndex(spread => spread.entry.id === id);
      closeModal('editorModal');
      setView('diary');
      refreshBook(currentIndex);
      renderAlbum();
      renderCalendar();
      toast('La giornata è stata conservata nel diario.');
    } catch (error) {
      console.error(error);
      toast(`Salvataggio non riuscito: ${error.message || 'controlla la connessione e le autorizzazioni Supabase.'}`);
    } finally { submitButton.disabled = false; }
  });

  $('calendarGrid').addEventListener('click',event => {
    const cell = event.target.closest('[data-day]');
    if (!cell) return;
    const day = Number(cell.dataset.day);
    const entry = sortedEntries().find(item => Number(item.month) === currentMonth+1 && Number(item.day) === day);
    if (entry) {
      const spreads = buildBookSpreads();
      const index = spreads.findIndex(spread => spread.entry.id === entry.id);
      if (index >= 0) goToSpread(index);
    }
  });

  $('prevMonth').addEventListener('click',() => { currentMonth = (currentMonth+11)%12; renderCalendar(); });
  $('nextMonth').addEventListener('click',() => { currentMonth = (currentMonth+1)%12; renderCalendar(); });

  $('bookPages').addEventListener('click',event => {
    const image = event.target.closest('[data-photo]');
    if (image) { const [entryIndex,imageIndex] = image.dataset.photo.split(':').map(Number); findImage(entryIndex,imageIndex); }
  });
  $('albumGrid').addEventListener('click',event => {
    const image = event.target.closest('[data-photo]');
    if (image) { const [entryIndex,imageIndex] = image.dataset.photo.split(':').map(Number); findImage(entryIndex,imageIndex); }
  });

  $('closeLightbox').addEventListener('click',() => $('lightbox').classList.remove('open'));
  $('lightbox').addEventListener('click',event => { if (event.target === $('lightbox')) $('lightbox').classList.remove('open'); });
  document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click',() => closeModal(button.dataset.close)));
  document.querySelectorAll('.modal-backdrop').forEach(backdrop => backdrop.addEventListener('click',event => { if (event.target === backdrop) closeModal(backdrop.id); }));

  document.addEventListener('keydown',event => {
    if (event.key === 'Escape') {
      document.querySelectorAll('.modal-backdrop.open').forEach(modal => closeModal(modal.id));
      $('lightbox').classList.remove('open');
    }
    if (currentView === 'diary' && !$('editorModal').classList.contains('open') && !$('accessModal').classList.contains('open') && !$('lightbox').classList.contains('open')) {
    if (event.key === 'ArrowRight') {
      if (portraitMode) {
        if (!isTurning && currentPortraitPage < portraitPageItems.length - 1) pageFlip?.flipNext('bottom');
      } else {
        turnTo(currentIndex + 1);
      }
    }

    if (event.key === 'ArrowLeft') {
      if (portraitMode) {
        if (!isTurning && currentPortraitPage > 0) pageFlip?.flipPrev('bottom');
      } else {
        turnTo(currentIndex - 1);
      }
    }
    }
  });

  const blobToDataURL = blob => new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
  const dataURLToBlob = data => fetch(data).then(response => response.blob());

  const imageToBlob = async image => {
    if (image.blob && isBlob(image.blob)) return image.blob;
    if (image.path) {
      const response = await fetch(getImageURL(image));
      if (!response.ok) throw new Error(`Impossibile scaricare la fotografia ${image.name || ''}.`);
      return response.blob();
    }
    throw new Error('Una fotografia non è disponibile per l’esportazione.');
  };

  $('exportBtn').addEventListener('click',async () => {
    try {
      const pages = [];
      for (const entry of entries) {
        const images = [];
        for (const image of entry.images || []) images.push({id:image.id,name:image.name,type:image.type,data:await blobToDataURL(await imageToBlob(image))});
        pages.push({id:entry.id,title:entry.title,day:entry.day,month:entry.month,place:entry.place,body:entry.body,contentBlocks:entry.contentBlocks,images,legacyGallery:entry.legacyGallery,createdAt:entry.createdAt,updatedAt:entry.updatedAt});
      }
      const file = new Blob([JSON.stringify({format:'nyx-chavelier-diary',version:2,pages},null,2)],{type:'application/json'});
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'diario-nyx-chavelier.json';
      link.click();
      URL.revokeObjectURL(url);
      toast('Copia di sicurezza esportata.');
    } catch (error) {
      console.error(error);
      toast('Non è stato possibile esportare il diario.');
    }
  });

  $('importBtn').addEventListener('click',() => $('importFile').click());
  $('importFile').addEventListener('change',async event => {
    const file = event.target.files[0];
    if (!file) return;
    if (!currentUser) { toast('Accedi prima di importare una copia.'); event.target.value = ''; return; }
    try {
      const data = JSON.parse(await file.text());
      if (data.format !== 'nyx-chavelier-diary' || !Array.isArray(data.pages)) throw new Error('Formato non valido');
      let imported = 0;
      for (const raw of data.pages) {
        const images = [];
        for (const image of raw.images || []) {
          if (image.data) images.push({id:image.id || crypto.randomUUID(),name:image.name || 'fotografia',type:image.type || 'image/jpeg',blob:await dataURLToBlob(image.data)});
          else if (image.path) images.push({...image});
        }
        const id = validUUID(raw.id) ? raw.id : crypto.randomUUID();
        const page = {
          id,
          title:raw.title || '',
          day:Number(raw.day),
          month:Number(raw.month),
          place:raw.place || '',
          body:raw.body || '',
          contentBlocks:Array.isArray(raw.contentBlocks) ? raw.contentBlocks : [{type:'text',text:String(raw.body || '')}],
          images:ensureImageIds(images),
          createdAt:raw.createdAt || Date.now(),
          updatedAt:raw.updatedAt || Date.now()
        };
        await savePage(page);
        imported++;
      }
      entries = await loadPages();
      pageCache.clear();
      const spreads = buildBookSpreads();
      const latest = sortedEntries().at(-1);
      currentIndex = latest ? spreads.findIndex(spread => spread.entry.id === latest.id) : -1;
      setView('diary');
      refreshBook(currentIndex);
      renderCalendar();
      renderAlbum();
      toast(`Importazione completata: ${imported} pagine.`);
    } catch (error) {
      console.error(error);
      toast(`Importazione non riuscita: ${error.message || 'la copia non è valida o risulta danneggiata.'}`);
    } finally { event.target.value = ''; }
  });

  const init = async () => {
    try {
      const [{data:sessionData,error:sessionError}] = await Promise.all([client.auth.getSession()]);
      if (sessionError) throw sessionError;
      currentUser = sessionData.session?.user || null;
      entries = await loadPages();
      if (currentUser) toggleAdmin(true);
      const spreads = buildBookSpreads();
      const latest = sortedEntries().at(-1);
      currentIndex = latest ? spreads.findIndex(spread => spread.entry.id === latest.id) : -1;
      refreshBook(currentIndex);
      renderCalendar();
      renderAlbum();
      if (currentUser) await migrateLegacyPages();
    } catch (error) {
      console.error('Inizializzazione del diario non riuscita:',error);
      $('bookPages').innerHTML = '<div class="page-blank"><div><span>✧</span>Il diario non è al momento disponibile. Riprova tra poco.</div></div>';
      toast('Non è stato possibile caricare i ricordi dal server.');
    }
  };

  let resizeTimer;
  window.addEventListener('resize',() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (currentView === 'diary' && !isTurning && pageFlip) { pageCache.clear(); refreshBook(currentIndex); }
    },250);
  });

  init();
})();
