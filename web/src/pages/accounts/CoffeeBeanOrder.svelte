<script lang="ts">
  import Button from '$lib/ui/Button.svelte';
  import { api } from '$lib/core/api';
  import { toast } from '$lib/core/toast.svelte.js';

  type Product = { id: number; name: string; description?: string; price?: number };
  type Category = { name: string; products: Product[] };
  type Basket = { subtotal?: number; total?: number; coupondiscount?: number; products?: Array<{ name: string; quantity: number; totalcost: number; choices?: Array<{ name: string }> }> };
  let { email, locationId }: { email: string; locationId: number } = $props();
  let categories = $state<Category[]>([]);
  let basket = $state<Basket | null>(null);
  let loading = $state(false);
  let adding = $state<number | null>(null);
  let applying = $state(false);
  let coupon = $state('');
  let loadedKey = '';

  async function loadMenu() {
    const key = `${email}:${locationId}`;
    if (loadedKey === key || loading) return;
    loadedKey = key;
    loading = true;
    try {
      const result = await api.get<{ categories: Category[] }>(`/coffeebean/menu?email=${encodeURIComponent(email)}&location_id=${locationId}`);
      categories = result.categories ?? [];
    } catch (e) {
      loadedKey = '';
      toast.error(e instanceof Error ? e.message : 'Could not load the Coffee Bean menu');
    } finally { loading = false; }
  }

  async function add(product: Product) {
    adding = product.id;
    try {
      const result = await api.post<Basket>('/coffeebean/cart/items', { email, location_id: locationId, product_id: product.id });
      basket = result;
      toast.success(`${product.name} added as a regular drink`);
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not add the drink to the cart'); }
    finally { adding = null; }
  }

  async function applyCoupon() {
    applying = true;
    try {
      basket = await api.post<Basket>('/coffeebean/cart/coupon', { email, code: coupon.trim() || 'free' });
      toast.success('Free regular drink coupon applied');
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not apply the coupon'); }
    finally { applying = false; }
  }

  $effect(() => { void loadMenu(); });
</script>

<section class="order" aria-label="Coffee Bean ordering">
  <div class="heading"><div><strong>Order a drink</strong><span>Complete menu · regular size</span></div>{#if loading}<span class="muted">Loading menu…</span>{/if}</div>
  {#if categories.length}
    <div class="categories">
      {#each categories as category}
        <details open>
          <summary>{category.name}<span>{category.products.length}</span></summary>
          <div class="products">
            {#each category.products as product}
              <button class="product" disabled={adding !== null} onclick={() => add(product)}>
                <span><b>{product.name}</b>{#if product.description}<small>{product.description}</small>{/if}</span>
                <span class="price">{product.price != null ? `$${Number(product.price).toFixed(2)}` : ''}<i>{adding === product.id ? 'Adding…' : 'Add'}</i></span>
              </button>
            {/each}
          </div>
        </details>
      {/each}
    </div>
  {:else if !loading}<p class="muted">No menu items are available at this store.</p>{/if}
  {#if basket}
    <div class="cart">
      <div class="cart-title"><strong>Cart</strong><span>{basket.products?.reduce((n, p) => n + p.quantity, 0) ?? 0} item(s)</span></div>
      {#each basket.products ?? [] as product}<div class="line"><span>{product.name} × {product.quantity}</span><span>${Number(product.totalcost).toFixed(2)}</span></div>{/each}
      <div class="total"><span>Total</span><b>${Number(basket.total ?? basket.subtotal ?? 0).toFixed(2)}</b></div>
      <div class="coupon"><input aria-label="Optional coupon code" bind:value={coupon} placeholder="Optional coupon code" /><Button size="sm" label="Apply free regular drink" loading={applying} onclick={applyCoupon} /></div>
      {#if basket.coupondiscount}<small class="discount">Coupon discount −${Number(basket.coupondiscount).toFixed(2)}</small>{/if}
    </div>
  {/if}
</section>

<style>
  .order { border-top: 1px solid var(--separator); padding: 14px 16px 18px; background: var(--fill-1); }.heading,.cart-title,.line,.total { display:flex; justify-content:space-between; gap:12px; align-items:center; }.heading div { display:grid; gap:3px; }.heading span,.muted,small { color:var(--label-2); font-size:var(--fs-footnote); }.categories { display:grid; gap:8px; margin-top:12px; }details { border:1px solid var(--separator); border-radius:10px; overflow:hidden; background:var(--background); }summary { cursor:pointer; padding:10px 12px; font-weight:600; display:flex; justify-content:space-between; }summary span { color:var(--label-2); font-weight:400; }.products { border-top:1px solid var(--separator); }.product { width:100%; border:0; border-bottom:1px solid var(--separator); background:transparent; color:var(--label); padding:10px 12px; display:flex; justify-content:space-between; text-align:left; gap:10px; font:inherit; cursor:pointer; }.product:last-child { border-bottom:0; }.product:disabled { opacity:.6; }.product span:first-child { display:grid; gap:3px; }.product small { display:block; line-height:1.25; }.price { display:grid; justify-items:end; gap:4px; white-space:nowrap; }.price i { color:var(--accent); font-style:normal; font-size:var(--fs-footnote); }.cart { margin-top:12px; border:1px solid var(--separator); border-radius:10px; padding:12px; background:var(--background); display:grid; gap:8px; }.line { font-size:var(--fs-subhead); }.total { border-top:1px solid var(--separator); padding-top:8px; }.coupon { display:flex; gap:8px; margin-top:4px; }.coupon input { min-width:0; flex:1; border:1px solid var(--separator); border-radius:9px; background:var(--fill-1); color:var(--label); padding:8px 9px; font:inherit; }.discount { color:var(--green, #1b8a4b); }
</style>
