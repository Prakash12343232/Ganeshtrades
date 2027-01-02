import { useState, useEffect, useCallback } from 'react';
import { useParams } from 'react-router-dom';
import { getProduct, getProductReviews, createReview, updateReview, deleteReview, markReviewHelpful, getAllReviews } from '../../services/api';
import { useCart } from '../../context/CartContext';
import { useAuth } from '../../context/AuthContext';
import toast from 'react-hot-toast';
import { FiShoppingCart, FiMinus, FiPlus, FiStar, FiThumbsUp, FiCheckCircle, FiShield, FiTag } from 'react-icons/fi';
import ProductImage from '../../components/common/ProductImage';
import LooseOrderControl from '../../components/common/LooseOrderControl';
import { DetailPageSkeleton } from '../../components/common/Skeleton';
import EmptyState from '../../components/common/EmptyState';
import { formatWeight, getDisplayRate, isWholesaleCustomer } from '../../utils/quantity';
import { applySeo, DEFAULT_IMAGE, SITE_URL } from '../../utils/seo';

export default function ProductDetail() {
  const { id } = useParams();
  const [product, setProduct] = useState(null);
  const [reviews, setReviews] = useState([]);
  const [ratingDist, setRatingDist] = useState({ 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 });
  const [selectedImage, setSelectedImage] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [loading, setLoading] = useState(true);
  const [reviewForm, setReviewForm] = useState({ rating: 5, comment: '' });
  const [submittingReview, setSubmittingReview] = useState(false);
  const [reviewPage, setReviewPage] = useState(1);
  const [reviewHasMore, setReviewHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [myReview, setMyReview] = useState(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [helpfulIds, setHelpfulIds] = useState(() => new Set());
  const { addToCart } = useCart();
  const { user } = useAuth();

  const fetchReviews = useCallback(async (page) => {
    const { data } = await getProductReviews(id, { page, limit: 10 });
    setReviews(prev => page === 1 ? (data.data || []) : [...prev, ...(data.data || [])]);
    if (data.ratingDistribution) setRatingDist(data.ratingDistribution);
    setReviewHasMore((data.pagination?.page || 1) < (data.pagination?.pages || 1));
    setReviewPage(page);
    return data;
  }, [id]);

  useEffect(() => {
    setLoading(true);
    setReviewHasMore(false);
    setLoadingMore(false);
    getProduct(id)
      .then(pRes => {
        const prod = pRes.data.data;
        setProduct(prod);
        if (prod.images && prod.images.length > 0) {
          setSelectedImage(prod.images[0]);
        } else {
          setSelectedImage(prod.image || '');
        }
      })
      .catch(() => toast.error('Failed to load product details'))
      .finally(() => setLoading(false));
    fetchReviews(1).catch(() => {});
  }, [id, fetchReviews]);

  useEffect(() => {
    if (!product) return;
    const isLooseProd = Boolean(product.allowLooseSelling);
    const rate = isLooseProd ? (product.pricePerKg ?? product.price) : product.price;
    const inStock = isLooseProd ? Number(product.stockGrams) > 0 : Number(product.stock) > 0;
    const canonical = `${SITE_URL}/products/${product._id || id}`;
    const rawImg = (product.images && product.images[0]) || product.image || '';
    const ogImage = rawImg.startsWith('http') ? rawImg : DEFAULT_IMAGE;
    const desc =
      product.description?.trim() ||
      `Buy ${product.name} online at Ganesh Trades for ₹${rate}/${isLooseProd ? 'kg' : product.unit || 'unit'}.`;

    applySeo({
      title: `${product.name} — Ganesh Trades`,
      description: `${desc} Order online from Ganesh Trades.`,
      canonical,
      ogType: 'product',
      image: ogImage,
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: product.name,
        description: desc,
        image: ogImage,
        brand: {
          '@type': 'Brand',
          name: product.brand || 'Ganesh Trades',
        },
        offers: {
          '@type': 'Offer',
          url: canonical,
          priceCurrency: 'INR',
          price: Number(rate || 0),
          availability: inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
        },
      },
    });
  }, [product, id]);

  const fetchMyReview = useCallback(async () => {
    if (!user) {
      setMyReview(null);
      setReviewForm({ rating: 5, comment: '' });
      return;
    }
    try {
      // Normalize the user id: login response uses `id`, getMe() uses `_id`.
      const userId = user._id || user.id;
      const res = await getAllReviews({ product: id, user: userId, limit: 1 });
      const mine = res.data?.data?.[0] || null;
      setMyReview(mine);
      setReviewForm(mine ? { rating: mine.rating, comment: mine.comment || '' } : { rating: 5, comment: '' });
      setConfirmingDelete(false);
    } catch {
      setMyReview(null);
      setReviewForm({ rating: 5, comment: '' });
    }
  }, [id, user]);

  useEffect(() => {
    fetchMyReview();
  }, [fetchMyReview]);

  const handleLoadMoreReviews = async () => {
    setLoadingMore(true);
    try {
      await fetchReviews(reviewPage + 1);
    } catch {
      toast.error('Failed to load more reviews');
    } finally {
      setLoadingMore(false);
    }
  };

  const handleReview = async (e) => {
    e.preventDefault();
    setSubmittingReview(true);
    try {
      await createReview({ product: id, ...reviewForm });
      toast.success('Review submitted for approval!');
      await fetchReviews(1);
      await fetchMyReview();
      setReviewForm({ rating: 5, comment: '' });
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to submit review');
    } finally {
      setSubmittingReview(false);
    }
  };

  const handleUpdateReview = async (e) => {
    e.preventDefault();
    if (!myReview) return;
    setSubmittingReview(true);
    try {
      await updateReview(myReview._id, reviewForm);
      toast.success('Review updated! It will reappear after approval.');
      await fetchReviews(1);
      await fetchMyReview();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update review');
    } finally {
      setSubmittingReview(false);
    }
  };

  const handleDeleteReview = async () => {
    if (!myReview) return;
    setSubmittingReview(true);
    try {
      await deleteReview(myReview._id);
      toast.success('Your review has been deleted');
      setMyReview(null);
      setReviewForm({ rating: 5, comment: '' });
      setConfirmingDelete(false);
      await fetchReviews(1);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to delete review');
    } finally {
      setSubmittingReview(false);
    }
  };

  const handleHelpful = async (reviewId) => {
    const prevReviews = reviews;
    const prevHelpfulIds = helpfulIds;
    // Optimistically reflect the helpful vote immediately
    setReviews(prev =>
      prev.map(r => (r._id === reviewId ? { ...r, helpfulCount: (r.helpfulCount || 0) + 1 } : r))
    );
    setHelpfulIds(prev => {
      const next = new Set(prev);
      next.add(reviewId);
      return next;
    });

    try {
      const res = await markReviewHelpful(reviewId);
      const serverCount = res?.data?.data?.helpfulCount;
      if (typeof serverCount === 'number') {
        setReviews(prev => prev.map(r => (r._id === reviewId ? { ...r, helpfulCount: serverCount } : r)));
      }
      toast.success('Marked as helpful!');
    } catch {
      setReviews(prevReviews);
      setHelpfulIds(prevHelpfulIds);
      toast.error('Failed to update');
    }
  };

  if (loading) return <DetailPageSkeleton />;
  if (!product) {
    return (
      <EmptyState
        icon="📦"
        title="Product not found"
        description="This item may have been removed or the link is outdated."
        action={{ label: 'Browse Products', to: '/products' }}
        secondaryAction={{ label: 'Go Home', to: '/' }}
      />
    );
  }

  const imagesList = (product.images && product.images.length > 0)
    ? product.images
    : product.image && !product.image.includes('default-product')
      ? [product.image]
      : [];

  const totalReviews = Object.values(ratingDist).reduce((a, b) => a + b, 0);
  const isLoose = Boolean(product.allowLooseSelling);
  const soldOut = isLoose ? !(Number(product.stockGrams) > 0) : product.stock === 0;
  const lowOnStock = isLoose
    ? Number(product.stockGrams) <= Number(product.minOrderQtyGrams || 0)
    : product.stock <= product.minStock;
  const isWholesale = Boolean(product.wholesalePrice && isWholesaleCustomer(user));
  const displayRate = getDisplayRate(product, user);

  return (
    <div className="animate-fadeIn space-y-8">
      {/* Main Product Section */}
      <div className="bg-navy-900 rounded-3xl shadow-2xl border border-navy-800 overflow-hidden">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-0">
          {/* Image & Gallery */}
          <div className="p-6 md:p-8 bg-navy-950 flex flex-col items-center justify-between border-b lg:border-b-0 lg:border-r border-navy-800/80">
            <div className="h-72 md:h-96 w-full flex items-center justify-center relative rounded-2xl overflow-hidden bg-navy-900 border border-navy-800 shadow-inner p-4">
              {product.isFeatured && (
                <span className="absolute top-3 left-3 z-10 px-3 py-1 bg-mint-500 text-navy-950 text-xs font-extrabold rounded-full shadow-md">
                  Featured
                </span>
              )}
              <ProductImage src={selectedImage || product.image} alt={product.name} />
              {(() => {
                try {
                  const photo = new URL(selectedImage || product.image);
                  const code = photo.pathname.match(/^\/images\/products\/([0-9/]+)\/front/)?.[1]?.replace(/\//g, '');
                  if (!['images.openfoodfacts.org', 'static.openfoodfacts.org'].includes(photo.hostname) || !code) return null;
                  return <div className="absolute bottom-7 left-2 z-10 rounded bg-black/75 px-2 py-1 text-[11px] text-white">
                    Photo: <a className="underline" href={`https://world.openfoodfacts.org/product/${code}`} target="_blank" rel="noopener noreferrer">Open Food Facts contributors</a>
                    {' · '}<a className="underline" href="https://creativecommons.org/licenses/by-sa/3.0/" target="_blank" rel="noopener noreferrer">CC BY-SA</a>
                  </div>;
                } catch { return null; }
              })()}
            </div>

            {/* Gallery Thumbnails */}
            {imagesList.length > 1 && (
              <div className="flex items-center gap-3 mt-4 overflow-x-auto pb-2 w-full justify-center">
                {imagesList.map((img, idx) => (
                  <button
                    key={idx}
                    onClick={() => setSelectedImage(img)}
                    className={`w-16 h-16 rounded-xl border-2 overflow-hidden bg-navy-900 p-1 transition-all flex-shrink-0 ${
                      selectedImage === img ? 'border-mint-400 shadow-md scale-105' : 'border-navy-700 opacity-60 hover:opacity-100'
                    }`}
                  >
                    <ProductImage src={img} alt="" showFallbackLabel={false} />
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Details */}
          <div className="p-6 md:p-10 flex flex-col justify-between">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-semibold text-mint-400 bg-mint-500/10 border border-mint-500/30 px-3 py-1 rounded-full capitalize">
                  {product.category?.replace(/_/g, ' ')}
                </span>
                {product.brand && (
                  <span className="text-xs font-medium text-slate-300 bg-navy-800 px-3 py-1 rounded-full border border-navy-700 flex items-center gap-1">
                    <FiTag className="text-mint-400" /> {product.brand}
                  </span>
                )}
              </div>

              <h1 className="text-2xl md:text-3xl font-bold text-white mt-3">{product.name}</h1>
              <p className="text-slate-400 mt-3 text-sm leading-relaxed">{product.description || 'No detailed description available.'}</p>

              {/* Rating summary */}
              {product.avgRating > 0 && (
                <div className="flex items-center gap-2 mt-4">
                  <div className="flex">
                    {[1, 2, 3, 4, 5].map((_, i) => (
                      <FiStar key={i} className={`w-4 h-4 ${i < Math.round(product.avgRating) ? 'text-amber-400 fill-amber-400' : 'text-slate-600'}`} />
                    ))}
                  </div>
                  <span className="text-sm font-semibold text-slate-200">{product.avgRating}</span>
                  <span className="text-sm text-slate-400">({product.reviewCount || reviews.length} reviews)</span>
                </div>
              )}

              {/* Price Display */}
              <div className="mt-6 p-4 bg-navy-950/80 rounded-2xl border border-navy-800">
                <div className="flex items-baseline gap-2 flex-wrap">
                  <span className="text-3xl font-extrabold text-mint-400">₹{displayRate}</span>
                  <span className="text-slate-400 text-sm">/ {isLoose ? 'kg' : product.unit}</span>
                  {isWholesale && (
                    <span className="px-2 py-0.5 bg-mint-500/15 border border-mint-500/30 text-mint-300 text-xs font-bold rounded-full">
                      Wholesale rate applied
                    </span>
                  )}
                </div>
                {product.wholesalePrice && !isWholesale && (
                  <p className="text-xs font-semibold text-mint-300 mt-1">
                    🏷️ Wholesale Price: ₹{product.wholesalePrice} / {isLoose ? 'kg' : product.unit} for bulk buyers
                  </p>
                )}
                {isWholesale && (
                  <p className="text-xs text-slate-400 mt-1">
                    Retail price: <span className="line-through">₹{isLoose ? (product.pricePerKg ?? product.price) : product.price}</span> / {isLoose ? 'kg' : product.unit}
                  </p>
                )}
                {isLoose && (
                  <p className="text-xs text-slate-400 mt-2">
                    Minimum order: {formatWeight(product.minOrderQtyGrams)}
                  </p>
                )}
              </div>
            </div>

            <div className="mt-8 space-y-4">
              {/* Quantity selector & Add to Cart */}
              {isLoose ? (
                <LooseOrderControl product={product} large />
              ) : (
                <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-4">
                  <div className="flex items-center justify-between sm:justify-start border border-navy-700 rounded-xl overflow-hidden bg-navy-950 w-full sm:w-auto">
                    <button type="button" onClick={() => setQuantity(Math.max(1, quantity - 1))} aria-label="Decrease quantity" className="p-3 hover:bg-navy-800 text-slate-200"><FiMinus /></button>
                    <span className="px-5 font-bold text-white text-base tabular-nums min-w-[3.25rem] text-center">{quantity}</span>
                    <button type="button" onClick={() => setQuantity(Math.min(product.stock, quantity + 1))} aria-label="Increase quantity" className="p-3 hover:bg-navy-800 text-slate-200"><FiPlus /></button>
                  </div>

                  <button
                    onClick={() => addToCart(product, quantity, { user })}
                    disabled={product.stock === 0}
                    className="flex-1 flex items-center justify-center gap-2 py-3.5 px-5 min-h-[3rem] bg-mint-500 text-navy-950 rounded-xl font-extrabold hover:bg-mint-400 transition-all disabled:opacity-40 shadow-lg shadow-mint-500/20"
                    id="add-to-cart-btn"
                  >
                    <FiShoppingCart className="w-5 h-5 shrink-0" /> {product.stock === 0 ? 'Out of Stock' : 'Add to Cart'}
                  </button>
                </div>
              )}

              {/* Stock availability status */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400 pt-2 border-t border-navy-800">
                <span>
                  Status:{' '}
                  <strong className={!lowOnStock && !soldOut ? 'text-mint-400' : !soldOut ? 'text-amber-400' : 'text-rose-400'}>
                    {soldOut
                      ? 'Out of Stock'
                      : lowOnStock
                        ? `Low Stock (${isLoose ? formatWeight(product.stockGrams) : `${product.stock} left`})`
                        : `In Stock (${isLoose ? formatWeight(product.stockGrams) : `${product.stock} ${product.unit}`} available)`}
                  </strong>
                </span>
                <span className="flex items-center gap-1 text-slate-400">
                  <FiShield className="text-mint-400 shrink-0" /> 100% Genuine Guaranteed
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Reviews & Ratings Section */}
      <div className="bg-navy-900 rounded-3xl shadow-2xl border border-navy-800 p-5 sm:p-6 md:p-8 space-y-6">
        <h2 className="text-xl font-bold text-white">Customer Reviews & Ratings</h2>

        {/* Rating Breakdown */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 bg-navy-950 p-5 sm:p-6 rounded-2xl border border-navy-800">
          <div className="flex flex-col items-center justify-center text-center">
            <span className="text-5xl font-extrabold text-white tabular-nums">{product.avgRating || '0.0'}</span>
            <div className="flex my-2">
              {[1, 2, 3, 4, 5].map((_, i) => (
                <FiStar key={i} className={`w-4 h-4 ${i < Math.round(product.avgRating || 0) ? 'text-amber-400 fill-amber-400' : 'text-slate-700'}`} />
              ))}
            </div>
            <span className="text-xs text-slate-400">Based on {totalReviews} rating(s)</span>
          </div>

          {/* Rating Bars */}
          <div className="md:col-span-2 space-y-2 flex flex-col justify-center">
            {[5, 4, 3, 2, 1].map(stars => {
              const count = ratingDist[stars] || 0;
              const pct = totalReviews > 0 ? Math.round((count / totalReviews) * 100) : 0;
              return (
                <div key={stars} className="flex items-center gap-3 text-xs">
                  <span className="w-8 font-semibold text-slate-300">{stars} ★</span>
                  <div className="flex-1 h-2 bg-navy-800 rounded-full overflow-hidden">
                    <div className="h-full bg-mint-400 rounded-full transition-all" style={{ width: `${pct}%` }} />
                  </div>
                  <span className="w-10 text-slate-400 text-right tabular-nums">{pct}%</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* My Review / Add Review Form */}
        {user ? (
          myReview ? (
            <form onSubmit={handleUpdateReview} className="p-5 sm:p-6 bg-navy-950 rounded-2xl border border-amber-500/30 space-y-4">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <h3 className="text-sm font-bold text-white">Your Review</h3>
                <span className={`px-3 py-1 rounded-full text-[11px] font-semibold capitalize ${myReview.status === 'approved' ? 'bg-mint-500/20 text-mint-300 border border-mint-500/30' : myReview.status === 'rejected' ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30' : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'}`}>
                  {myReview.status}
                </span>
              </div>
              <p className="text-xs text-slate-400">
                {myReview.status === 'pending'
                  ? 'Your review is awaiting approval and will appear once moderated.'
                  : myReview.status === 'rejected'
                    ? 'Your previous review was rejected by the seller. Edit it below to resubmit for approval.'
                    : 'You have already reviewed this product. Update or delete it below.'}
              </p>
              <div className="flex items-center gap-3 flex-wrap">
                <span className="text-xs font-semibold text-slate-300">Your Rating:</span>
                <div className="flex gap-1">
                  {[1, 2, 3, 4, 5].map(s => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setReviewForm(p => ({ ...p, rating: s }))}
                      className={`text-2xl transition-all ${s <= reviewForm.rating ? 'text-amber-400 scale-110' : 'text-slate-600 hover:text-amber-200'}`}
                    >
                      ★
                    </button>
                  ))}
                </div>
              </div>
              <textarea
                value={reviewForm.comment}
                onChange={e => setReviewForm(p => ({ ...p, comment: e.target.value }))}
                className="w-full p-3.5 border border-navy-700 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-mint-500 bg-navy-900 text-slate-100 placeholder-slate-500"
                placeholder="Update your experience with this product..."
                rows={3}
                required
              />
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  disabled={submittingReview}
                  className="px-6 py-2.5 min-w-[140px] bg-mint-500 text-navy-950 rounded-xl text-sm font-bold hover:bg-mint-400 transition-all disabled:opacity-50 shadow-md shadow-mint-500/20"
                  id="update-review-btn"
                >
                  {submittingReview ? 'Saving...' : 'Update Review'}
                </button>
                {confirmingDelete ? (
                  <>
                    <button
                      type="button"
                      onClick={handleDeleteReview}
                      disabled={submittingReview}
                      className="px-4 py-2.5 min-w-[140px] bg-rose-600 text-white rounded-xl text-sm font-semibold hover:bg-rose-500 transition-all disabled:opacity-50"
                    >
                      Yes, Delete Review
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmingDelete(false)}
                      className="px-4 py-2.5 bg-navy-800 border border-navy-700 text-slate-300 rounded-xl text-sm font-medium hover:bg-navy-700 transition-all"
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmingDelete(true)}
                    className="px-4 py-2.5 bg-navy-900 border border-rose-500/40 text-rose-400 rounded-xl text-sm font-medium hover:bg-rose-500/10 transition-all"
                    id="delete-review-btn"
                  >
                    Delete Review
                  </button>
                )}
              </div>
              <p className="text-[11px] text-slate-500">Note: Updated reviews are re-moderated before appearing publicly.</p>
            </form>
          ) : (
            <form onSubmit={handleReview} className="p-5 sm:p-6 bg-navy-950 rounded-2xl border border-navy-800 space-y-4">
              <h3 className="text-sm font-bold text-white">Write a Review</h3>
              <div className="flex items-center gap-3 flex-wrap">
                <span className="text-xs font-semibold text-slate-300">Your Rating:</span>
                <div className="flex gap-1">
                  {[1, 2, 3, 4, 5].map(s => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setReviewForm(p => ({ ...p, rating: s }))}
                      className={`text-2xl transition-all ${s <= reviewForm.rating ? 'text-amber-400 scale-110' : 'text-slate-600 hover:text-amber-200'}`}
                    >
                      ★
                    </button>
                  ))}
                </div>
              </div>
              <textarea
                value={reviewForm.comment}
                onChange={e => setReviewForm(p => ({ ...p, comment: e.target.value }))}
                className="w-full p-3.5 border border-navy-700 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-mint-500 bg-navy-900 text-slate-100 placeholder-slate-500"
                placeholder="Share your experience with this product (quality, freshness, packaging...)"
                rows={3}
                required
              />
              <button
                type="submit"
                disabled={submittingReview}
                className="px-6 py-2.5 min-w-[140px] bg-mint-500 text-navy-950 rounded-xl text-sm font-bold hover:bg-mint-400 transition-all disabled:opacity-50 shadow-md shadow-mint-500/20"
                id="submit-review-btn"
              >
                {submittingReview ? 'Submitting...' : 'Submit Review'}
              </button>
              <p className="text-[11px] text-slate-500">Note: Reviews are moderated before appearing publicly.</p>
            </form>
          )
        ) : (
          <div className="p-4 bg-navy-950 rounded-xl text-center text-sm text-slate-400 border border-navy-800">
            Please log in to write a review for this product.
          </div>
        )}

        {/* Reviews List */}
        <div className="space-y-4 pt-2">
          {reviews.length === 0 ? (
            <EmptyState
              compact
              icon={<FiStar className="w-6 h-6" />}
              title="No approved reviews yet"
              description={user ? 'Be the first to share your thoughts using the review box above.' : 'Sign in to leave a review or browse more products.'}
              action={user ? undefined : { label: 'Sign In to Review', to: '/login' }}
              secondaryAction={{ label: 'Browse More Products', to: '/products' }}
            />
          ) : (
            <>
              {reviews.map(review => {
                const isHelpful = helpfulIds.has(review._id);
                return (
                  <div key={review._id} className="p-4 sm:p-5 bg-navy-950 rounded-2xl border border-navy-800 space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-9 h-9 bg-mint-500/10 border border-mint-500/30 text-mint-400 rounded-full flex items-center justify-center font-bold text-sm shrink-0">
                          {review.user?.name?.[0] || 'U'}
                        </div>
                        <div className="min-w-0">
                          <h4 className="font-semibold text-sm text-white truncate">{review.user?.name || 'Customer'}</h4>
                          <p className="text-[11px] text-slate-400">{new Date(review.createdAt).toLocaleDateString('en-IN')}</p>
                        </div>
                      </div>
                      <div className="flex shrink-0">
                        {[...Array(5)].map((_, i) => (
                          <span key={i} className={`text-sm ${i < review.rating ? 'text-amber-400' : 'text-slate-700'}`}>★</span>
                        ))}
                      </div>
                    </div>

                    <p className="text-sm text-slate-300 sm:pl-12">{review.comment}</p>

                    {/* Admin Response */}
                    {review.adminResponse && (
                      <div className="sm:ml-12 p-3 bg-navy-900 rounded-xl border border-mint-500/20 text-xs space-y-1">
                        <span className="font-semibold text-mint-400 flex items-center gap-1">
                          <FiCheckCircle className="text-mint-400" /> Seller Response
                        </span>
                        <p className="text-slate-300">{review.adminResponse}</p>
                      </div>
                    )}

                    {/* Helpful Button — requires login; the backend endpoint is protect-guarded */}
                    {user && (
                      <div className="flex justify-end pr-1">
                        <button
                          type="button"
                          onClick={() => handleHelpful(review._id)}
                          aria-pressed={isHelpful}
                          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors min-w-[104px] justify-center tabular-nums ${isHelpful ? 'bg-mint-500/15 text-mint-300 border border-mint-500/30' : 'text-slate-400 hover:text-mint-400 hover:bg-navy-900'}`}
                        >
                          <FiThumbsUp /> Helpful ({review.helpfulCount || 0})
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
              {reviewHasMore && (
                <div className="flex justify-center pt-2">
                  <button
                    onClick={handleLoadMoreReviews}
                    disabled={loadingMore}
                    className="px-6 py-2.5 min-w-[170px] bg-navy-900 border border-mint-500/40 text-mint-400 rounded-xl text-sm font-semibold hover:bg-mint-500/10 disabled:opacity-50 transition-all"
                    id="load-more-reviews"
                  >
                    {loadingMore ? 'Loading...' : 'Load More Reviews'}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
