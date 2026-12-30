/**
 * كود Cloudflare Worker لربط موقع Secure X بـ Notion Database
 * 
 * المتغيرات المطلوب إضافتها في إعدادات الـ Worker (Settings -> Variables and Secrets):
 * 1. NOTION_TOKEN : الـ Internal Integration Secret من Notion
 * 2. NOTION_DB_ID : الـ Database ID الخاص بجدول الأسئلة في Notion
 * 
 * أعمدة الجدول المطلوبة في Notion Database (بنفس الأسماء والحروف):
 * - Text (Title) : نص السؤال أو الرد
 * - ID (Rich text) : المعرّف الفريد
 * - Parent (Rich text) : فاضي لو سؤال، أو ID السؤال لو رد
 * - Category (Select أو Rich text) : انتركم / كالون / كاميرا / اكسسوارات / كابلات / عام
 */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json;charset=utf-8', ...CORS },
  });
}

function norm(x) {
  return String(x || '')
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim();
}

function detectCat(text) {
  const n = norm(text);
  const cats = [
    { name: 'انتركم', keys: ['انتركم','إنتركم','انتركوم','سماعه','شاشه','صوتي','اذاعه','جرس','نداء','فيديو','مرئي'] },
    { name: 'كالون', keys: ['كالون','كوالين','قفل','اقفال','سمارت','لوك','باب','بصمه','كارت','دخول'] },
    { name: 'كاميرا', keys: ['كاميرا','كاميرات','مراقبه','تصوير','تسجيل','dvr','nvr','هيكفيجن','داهوا','عدسه','رؤيه'] },
    { name: 'اكسسوارات', keys: ['اكسسوار','اكسسورات','اكسسوارات','باور','ترانس','ادابتر','حامل','ستاند','بي ان سي','bnc','جاك','فيشه','بوكس','علبه','ماوس'] },
    { name: 'كابلات', keys: ['كابل','كابلات','كبل','كبلات','سلك','اسلاك','cat6','cat5','فايبر','تمديد','توصيل','شبكه','شبكات','نت','ايثرنت','تارجت','راك'] }
  ];
  for (const c of cats) {
    if (c.keys.some(k => n.includes(norm(k)))) return c.name;
  }
  return 'عام';
}

function richText(prop) {
  if (!prop) return '';
  const arr = prop.title || prop.rich_text || [];
  return arr.map(t => t.plain_text || '').join('');
}

async function getRows(env) {
  const res = await fetch(`https://api.notion.com/v1/databases/${env.NOTION_DB_ID}/query`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${env.NOTION_TOKEN}`,
      'Notion-Version': '2022-06-28',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      page_size: 100,
      sorts: [{ timestamp: 'created_time', direction: 'ascending' }],
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || 'Notion query failed');
  return (data.results || []).map(p => ({
    id: richText(p.properties.ID) || p.id,
    q: richText(p.properties.Parent),
    text: richText(p.properties.Text),
    cat: p.properties.Category?.select?.name || richText(p.properties.Category) || '',
  })).filter(r => r.text);
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }
    try {
      if (request.method === 'GET') {
        const rows = await getRows(env);
        return json({ rows });
      }
      if (request.method === 'POST') {
        const body = await request.json();
        if (body.website) return json({ error: 'تم رفض الرسالة.' }, 400);
        const text = String(body.text || '').trim();
        const q = body.q ? String(body.q) : '';
        if (text.length < 2 || text.length > 500) {
          return json({ error: 'اكتب من حرفين لـ 500 حرف.' }, 400);
        }
        const rows = await getRows(env);
        if (!q) {
          const dup = rows.find(r => !r.q && norm(r.text) === norm(text));
          if (dup) return json({ rows, duplicate: dup.text });
        }
        const id = String(Date.now()) + '_' + Math.floor(Math.random() * 999);
        const cat = q ? '' : detectCat(text);

        const properties = {
          Text: { title: [{ text: { content: text } }] },
          ID: { rich_text: [{ text: { content: id } }] },
          Parent: { rich_text: q ? [{ text: { content: q } }] : [] },
        };
        if (cat) {
          properties.Category = { select: { name: cat } };
        }

        const createRes = await fetch('https://api.notion.com/v1/pages', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${env.NOTION_TOKEN}`,
            'Notion-Version': '2022-06-28',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            parent: { database_id: env.NOTION_DB_ID },
            properties,
          }),
        });
        const created = await createRes.json();
        if (!createRes.ok) throw new Error(created.message || 'Notion insert failed');

        rows.push({ id, q, text, cat });
        return json({ rows });
      }
      return json({ error: 'Method not allowed' }, 405);
    } catch (err) {
      return json({ error: err.message || 'Server error' }, 500);
    }
  },
};
