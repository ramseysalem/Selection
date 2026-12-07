import { useState, useEffect } from 'react';
import { useAuthStore } from '../stores/authStore';
import { WardrobeItem } from '../types/wardrobe';
import type { FeedbackAction, OutfitSlot, Recommendation, RecommendationResponse, ScorerName } from '../types/recommendation';
import { apiUrl } from '../config';

interface WeatherData {
  temperature: number;
  feelsLike: number;
  humidity: number;
  description: string;
  icon: string;
  windSpeed?: number;
  location: {
    name: string;
    country: string;
    lat?: number;
    lon?: number;
  };
}

interface OutfitContext {
  temperature: 'hot' | 'warm' | 'mild' | 'cool' | 'cold' | 'freezing';
  layers: 'none' | 'light' | 'medium' | 'heavy';
  waterproof: boolean;
  breathable: boolean;
}

const OCCASIONS = [
  { value: 'casual', label: 'Casual', emoji: '😎' },
  { value: 'work', label: 'Work', emoji: '💼' },
  { value: 'school', label: 'School', emoji: '📚' },
  { value: 'formal', label: 'Formal', emoji: '🎩' },
  { value: 'semi-formal', label: 'Semi Formal', emoji: '👔' },
  { value: 'date', label: 'Date', emoji: '🌹' },
  { value: 'party', label: 'Party', emoji: '🎉' },
  { value: 'active', label: 'Active', emoji: '🏃‍♂️' },
];

const SLOTS: Array<{ slot: OutfitSlot; label: string; emoji: string }> = [
  { slot: 'top', label: 'Top', emoji: '👕' },
  { slot: 'bottom', label: 'Bottom', emoji: '👖' },
  { slot: 'outerwear', label: 'Layer', emoji: '🧥' },
  { slot: 'footwear', label: 'Shoes', emoji: '👟' },
];

const SCORE_LABELS: Record<ScorerName, string> = {
  color: 'Color',
  formality: 'Formality',
  weather: 'Weather',
  occasion: 'Occasion',
  season: 'Season',
  pattern: 'Pattern',
  freshness: 'Freshness',
};

const newSeed = () => String(Math.floor(Math.random() * 2 ** 31));

export default function Home() {
  const [location, setLocation] = useState('');
  const [occasion, setOccasion] = useState('casual');
  const [isGenerating, setIsGenerating] = useState(false);
  const [wardrobeItems, setWardrobeItems] = useState<WardrobeItem[]>([]);
  const [weather, setWeather] = useState<WeatherData | null>(null);
  const [outfitContext, setOutfitContext] = useState<OutfitContext | null>(null);
  const [isLoadingWeather, setIsLoadingWeather] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);

  const [result, setResult] = useState<RecommendationResponse | null>(null);
  const [selected, setSelected] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [feedbackGiven, setFeedbackGiven] = useState<Record<string, FeedbackAction>>({});

  const { accessToken } = useAuthStore();

  useEffect(() => {
    if (accessToken) {
      fetchWardrobeItems();
      getUserLocation();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken]);

  const authHeaders = () => ({ Authorization: `Bearer ${accessToken}` });

  const fetchWardrobeItems = async () => {
    try {
      const response = await fetch(apiUrl('/api/wardrobe'), { headers: authHeaders() });
      if (response.ok) {
        const data = await response.json();
        setWardrobeItems(data.items || []);
      }
    } catch (err) {
      console.error('Failed to fetch wardrobe items:', err);
    }
  };

  const getUserLocation = () => {
    if (!('geolocation' in navigator)) return;
    setIsLoadingWeather(true);
    setLocationError(null);
    navigator.geolocation.getCurrentPosition(
      position => fetchWeatherByCoordinates(position.coords.latitude, position.coords.longitude),
      geoError => {
        const messages: Record<number, string> = {
          1: 'Location access denied — enter your city instead.',
          2: 'Location unavailable — enter your city instead.',
          3: 'Location request timed out — try again.',
        };
        setLocationError(messages[geoError.code] ?? 'Location access failed');
        setIsLoadingWeather(false);
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 },
    );
  };

  const fetchWeatherByCoordinates = async (lat: number, lon: number) => {
    if (!accessToken) return;
    try {
      const response = await fetch(apiUrl(`/api/weather/coordinates?lat=${lat}&lon=${lon}`), { headers: authHeaders() });
      if (response.ok) {
        const data = await response.json();
        setWeather({ ...data.weather, location: { ...data.weather.location, lat, lon } });
        setOutfitContext(data.outfitContext);
        setLocation(`${data.weather.location.name}, ${data.weather.location.country}`);
      }
    } catch (err) {
      console.error('Weather fetch error:', err);
    } finally {
      setIsLoadingWeather(false);
    }
  };

  const fetchWeatherByCity = async (cityName: string) => {
    if (!accessToken || !cityName.trim()) return;
    setIsLoadingWeather(true);
    setLocationError(null);
    try {
      const response = await fetch(apiUrl(`/api/weather/city?city=${encodeURIComponent(cityName)}`), { headers: authHeaders() });
      if (response.ok) {
        const data = await response.json();
        setWeather(data.weather);
        setOutfitContext(data.outfitContext);
      } else {
        setLocationError('Could not find weather for that city.');
      }
    } catch (err) {
      console.error('Weather fetch error:', err);
    } finally {
      setIsLoadingWeather(false);
    }
  };

  /** Ask the backend engine for outfits. A new seed reshuffles among the good options. */
  const generateOutfit = async (seed: string = newSeed()) => {
    if (wardrobeItems.length === 0 || !accessToken) return;
    setIsGenerating(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(apiUrl('/api/wardrobe/recommendations'), {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          occasion,
          seed,
          // Weather from the widget is already °F (Open-Meteo, fahrenheit); the server fetches it if omitted.
          weather: weather
            ? { temperature: weather.temperature, feels_like: weather.feelsLike, description: weather.description, wind_mph: weather.windSpeed, unit: 'F' }
            : undefined,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to generate recommendations');
      setResult(data);
      setSelected(0);
      setFeedbackGiven({});
      if (data.recommendations.length === 0) setError(data.message || 'No outfit found.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setIsGenerating(false);
    }
  };

  const current: Recommendation | undefined = result?.recommendations[selected];

  const sendFeedback = async (action: FeedbackAction) => {
    if (!current?.recommendation_id) return;
    const id = current.recommendation_id;
    try {
      let response: Response;
      if (action === 'worn') {
        const itemIds = Object.values(current.items).filter(Boolean).map(i => i!.id);
        response = await fetch(apiUrl('/api/usage/wear-confirmation'), {
          method: 'POST',
          headers: { ...authHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ itemIds, occasion, recommendationId: id }),
        });
      } else {
        response = await fetch(apiUrl(`/api/recommendations/${id}/feedback`), {
          method: 'POST',
          headers: { ...authHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ action }),
        });
      }
      if (!response.ok) throw new Error('Feedback failed');
      setFeedbackGiven(prev => ({ ...prev, [id]: action }));
      if (action === 'worn') {
        setNotice('✅ Logged! Those pieces will rest in rotation for a few days.');
        fetchWardrobeItems();
      } else if (action === 'liked') {
        setNotice('💜 Noted — you\'ll see more like this.');
      } else {
        setNotice('👌 Got it — fewer like this.');
        if (result && selected < result.recommendations.length - 1) setSelected(selected + 1);
      }
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const selectedOccasion = OCCASIONS.find(o => o.value === occasion);
  const given = current?.recommendation_id ? feedbackGiven[current.recommendation_id] : undefined;

  return (
    <div className="min-h-screen flex flex-col items-center justify-center px-4">
      <div className="w-full max-w-4xl mx-auto">
        {/* Header */}
        <div className="text-center my-12 pt-2">
          <div className="flex flex-col items-center mb-6">
            <img src="/SelectionLogo.png" alt="Selection Logo" className="h-32 mb-6 drop-shadow-lg" />
          </div>
          <p className="text-gray-700 text-lg">Get personalized outfit suggestions based on weather, occasion, and your wardrobe</p>
        </div>

        {/* Input Controls */}
        <div className="bg-gray-800/60 backdrop-blur-sm rounded-2xl border border-gray-700 p-8 mb-8">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {/* Location Input */}
            <div className="space-y-2">
              <label className="block text-sm font-medium text-gray-300">📍 Location</label>
              <div className="relative">
                <input
                  type="text"
                  value={location}
                  onChange={e => setLocation(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && fetchWeatherByCity(location)}
                  placeholder="Enter your city..."
                  className="w-full bg-gray-900/50 border border-gray-600 rounded-xl px-4 py-3 text-white placeholder-gray-400 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
                />
                {isLoadingWeather && (
                  <div className="absolute right-3 top-1/2 transform -translate-y-1/2">
                    <span className="animate-spin text-blue-400">⏳</span>
                  </div>
                )}
              </div>
              <div className="flex space-x-2">
                <button
                  onClick={() => fetchWeatherByCity(location)}
                  disabled={isLoadingWeather || !location.trim()}
                  className="text-sm bg-blue-600/20 hover:bg-blue-600/30 text-blue-400 px-3 py-1 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Search
                </button>
                <button
                  onClick={getUserLocation}
                  disabled={isLoadingWeather}
                  className="text-sm bg-green-600/20 hover:bg-green-600/30 text-green-400 px-3 py-1 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Use My Location
                </button>
              </div>
              {locationError && <p className="text-xs text-amber-400">{locationError}</p>}
            </div>

            {/* Occasion Dropdown */}
            <div className="space-y-2">
              <label className="block text-sm font-medium text-gray-300">🎯 Occasion</label>
              <select
                value={occasion}
                onChange={e => setOccasion(e.target.value)}
                className="w-full bg-gray-900/50 border border-gray-600 rounded-xl px-4 py-3 text-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
              >
                {OCCASIONS.map(occ => (
                  <option key={occ.value} value={occ.value}>
                    {occ.emoji} {occ.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Generate Button */}
            <div className="space-y-2">
              <label className="block text-sm font-medium text-gray-300">✨ Outfit</label>
              <button
                onClick={() => generateOutfit()}
                disabled={isGenerating || wardrobeItems.length === 0}
                className="w-full bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-700 hover:to-purple-700 text-white px-6 py-3 rounded-xl font-medium transition-all duration-200 transform hover:scale-105 disabled:opacity-50 disabled:cursor-not-allowed disabled:transform-none flex items-center justify-center space-x-2"
                title={wardrobeItems.length === 0 ? 'Add items to your wardrobe first' : 'Generate outfit suggestions'}
              >
                {isGenerating ? (
                  <>
                    <span className="animate-spin">⏳</span>
                    <span>Generating...</span>
                  </>
                ) : wardrobeItems.length === 0 ? (
                  <>
                    <span>📦</span>
                    <span>Add Wardrobe Items First</span>
                  </>
                ) : (
                  <>
                    <span>✨</span>
                    <span>Select My Outfit</span>
                  </>
                )}
              </button>
              {result && result.recommendations.length > 0 && (
                <button
                  onClick={() => generateOutfit(newSeed())}
                  disabled={isGenerating}
                  className="w-full text-sm bg-purple-600/20 hover:bg-purple-600/30 text-purple-300 px-3 py-2 rounded-lg transition-colors disabled:opacity-50"
                  title="Show different combinations"
                >
                  🔀 Shuffle
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Weather Display */}
        {weather && (
          <div className="bg-gray-800/60 backdrop-blur-sm rounded-2xl border border-gray-700 p-6 mb-8">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold text-white flex items-center space-x-2">
                <span>🌤️</span>
                <span>Current Weather</span>
              </h3>
              <span className="text-sm text-gray-400">
                {weather.location.name}, {weather.location.country}
              </span>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="text-center">
                <div className="text-2xl font-bold text-white">{weather.temperature}°F</div>
                <div className="text-sm text-gray-400">Temperature</div>
              </div>
              <div className="text-center">
                <div className="text-2xl font-bold text-white">{weather.feelsLike}°F</div>
                <div className="text-sm text-gray-400">Feels Like</div>
              </div>
              <div className="text-center">
                <div className="text-lg font-medium text-white capitalize">{weather.description}</div>
                <div className="text-sm text-gray-400">Conditions</div>
              </div>
              <div className="text-center">
                <div className="text-lg font-medium text-white">{weather.humidity}%</div>
                <div className="text-sm text-gray-400">Humidity</div>
              </div>
            </div>
            {(result?.weather_context?.suggestion || outfitContext) && (
              <div className="mt-4 p-4 bg-gray-900/50 rounded-xl">
                <h4 className="text-sm font-medium text-gray-300 mb-2 text-center">Outfit Guidance</h4>
                <div className="flex flex-wrap gap-2 text-xs justify-center">
                  {result?.weather_context?.suggestion && (
                    <span className="px-2 py-1 bg-blue-600/20 text-blue-300 rounded-full">{result.weather_context.suggestion}</span>
                  )}
                  {outfitContext && !result?.weather_context?.suggestion && (
                    <>
                      <span className="px-2 py-1 bg-blue-600/20 text-blue-400 rounded-full">{outfitContext.temperature} weather</span>
                      <span className="px-2 py-1 bg-purple-600/20 text-purple-400 rounded-full">{outfitContext.layers} layers</span>
                      {outfitContext.waterproof && <span className="px-2 py-1 bg-cyan-600/20 text-cyan-400 rounded-full">waterproof recommended</span>}
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Outfit Suggestions */}
        {wardrobeItems.length === 0 ? (
          <div className="bg-gray-800/60 backdrop-blur-sm rounded-2xl border border-gray-700 p-12 text-center">
            <div className="text-6xl mb-4">👔</div>
            <h3 className="text-xl font-semibold text-white mb-2">Build Your Wardrobe First</h3>
            <p className="text-gray-300 mb-6">Add some clothing items to your wardrobe to get outfit suggestions</p>
            <button
              onClick={() => (window.location.href = '/wardrobe')}
              className="bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-700 hover:to-purple-700 text-white px-8 py-3 rounded-xl font-medium transition-all duration-200 transform hover:scale-105"
            >
              📷 Add Items to Wardrobe
            </button>
          </div>
        ) : (
          <div className="space-y-6">
            {error && (
              <div className="bg-amber-900/30 border border-amber-700 text-amber-200 rounded-xl p-4 text-sm text-center">{error}</div>
            )}
            {notice && (
              <div className="bg-green-900/30 border border-green-700 text-green-200 rounded-xl p-3 text-sm text-center">{notice}</div>
            )}

            {/* Option tabs */}
            {result && result.recommendations.length > 1 && (
              <div className="flex justify-center gap-2">
                {result.recommendations.map((r, i) => (
                  <button
                    key={r.recommendation_id ?? i}
                    onClick={() => setSelected(i)}
                    className={`px-4 py-2 rounded-xl text-sm font-medium transition-colors ${
                      i === selected ? 'bg-purple-600 text-white' : 'bg-gray-800/60 text-gray-300 hover:bg-gray-700/60 border border-gray-700'
                    }`}
                  >
                    Option {i + 1} · {Math.round(r.score * 100)}%
                  </button>
                ))}
              </div>
            )}

            {/* Item cards */}
            <div className={`grid grid-cols-1 gap-6 ${current && Object.values(current.items).filter(Boolean).length > 2 ? 'md:grid-cols-2 lg:grid-cols-4' : 'md:grid-cols-2'}`}>
              {SLOTS.filter(s => (current ? !!current.items[s.slot] : s.slot === 'top' || s.slot === 'bottom')).map(({ slot, label, emoji }) => {
                const item = current?.items[slot];
                return (
                  <div key={slot} className="bg-gray-800/60 backdrop-blur-sm rounded-2xl border border-gray-700 p-6">
                    <div className="text-center mb-4">
                      <h3 className="text-lg font-semibold text-white mb-1">
                        {emoji} {label}
                      </h3>
                      <p className="text-gray-400 text-sm">
                        For {selectedOccasion?.label.toLowerCase()}
                        {weather && <span> at {weather.feelsLike}°F</span>}
                      </p>
                    </div>
                    {item ? (
                      <div className="space-y-4">
                        <div className="aspect-square rounded-xl overflow-hidden bg-gray-900">
                          <img src={item.image_url || apiUrl(`/api/wardrobe/${item.id}/image`)} alt={item.name} className="w-full h-full object-cover" />
                        </div>
                        <div className="text-center">
                          <h4 className="text-white font-medium">{item.name}</h4>
                          {item.brand && <p className="text-gray-400 text-sm">{item.brand}</p>}
                          <div className="flex items-center justify-center space-x-2 mt-2">
                            <div className="w-4 h-4 rounded-full border border-gray-600" style={{ backgroundColor: item.color_primary }} />
                            {item.color_secondary && (
                              <div className="w-4 h-4 rounded-full border border-gray-600" style={{ backgroundColor: item.color_secondary }} />
                            )}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="aspect-square rounded-xl bg-gray-900 flex items-center justify-center">
                        <div className="text-center text-gray-500">
                          <div className="text-4xl mb-2">{emoji}</div>
                          <p>Click "Select My Outfit" to get suggestions</p>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Why this outfit */}
            {current && (
              <div className="bg-gray-800/60 backdrop-blur-sm rounded-2xl border border-gray-700 p-6">
                <div className="flex items-baseline justify-between mb-4">
                  <h3 className="text-lg font-semibold text-white">Why this outfit</h3>
                  <span className="text-2xl font-bold text-white">{Math.round(current.score * 100)}%</span>
                </div>
                <ul className="space-y-1 mb-4">
                  {current.explanations.map(e => (
                    <li key={e} className="text-sm text-gray-200">
                      ✓ {e}
                    </li>
                  ))}
                  {current.warnings.map(w => (
                    <li key={w} className="text-sm text-amber-300">
                      ⚠ {w}
                    </li>
                  ))}
                </ul>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2">
                  {(Object.keys(SCORE_LABELS) as ScorerName[]).map(name => {
                    const v = current.sub_scores[name];
                    return (
                      <div key={name} className="flex items-center gap-3 text-xs">
                        <span className="w-20 text-gray-400">{SCORE_LABELS[name]}</span>
                        <div className="flex-1 h-2 bg-gray-900 rounded-full overflow-hidden">
                          {v != null && (
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-blue-500 to-purple-500"
                              style={{ width: `${Math.round(v * 100)}%` }}
                            />
                          )}
                        </div>
                        <span className="w-10 text-right text-gray-300">{v == null ? 'n/a' : Math.round(v * 100)}</span>
                      </div>
                    );
                  })}
                </div>

                {/* Feedback */}
                <div className="mt-6 flex flex-wrap justify-center gap-3">
                  <button
                    onClick={() => sendFeedback('worn')}
                    disabled={!current.recommendation_id || given === 'worn'}
                    className="bg-gradient-to-r from-green-600 to-teal-600 hover:from-green-700 hover:to-teal-700 text-white px-6 py-2 rounded-xl font-medium transition-all disabled:opacity-50"
                  >
                    ✅ Wore it
                  </button>
                  <button
                    onClick={() => sendFeedback('liked')}
                    disabled={!current.recommendation_id || !!given}
                    className="bg-purple-600/30 hover:bg-purple-600/50 text-purple-200 px-6 py-2 rounded-xl font-medium transition-colors disabled:opacity-50"
                  >
                    💜 Like
                  </button>
                  <button
                    onClick={() => sendFeedback('skipped')}
                    disabled={!current.recommendation_id || !!given}
                    className="bg-gray-700/60 hover:bg-gray-700 text-gray-200 px-6 py-2 rounded-xl font-medium transition-colors disabled:opacity-50"
                  >
                    ⏭ Skip
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {wardrobeItems.length > 0 && (
          <div className="mt-8 mb-8 text-center">
            <p className="text-gray-400 text-sm">
              Matching across {wardrobeItems.length} items in your wardrobe
              {weather && <span> with current {weather.location.name} weather</span>}
              {result?.pending_items ? <span> · {result.pending_items} still being analyzed</span> : null}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
