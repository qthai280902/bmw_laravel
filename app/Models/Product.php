<?php

namespace App\Models;

use App\Enums\VehicleType;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\HasOne;
use Illuminate\Database\Eloquent\SoftDeletes;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

class Product extends Model
{
    use HasFactory, SoftDeletes;

    protected $fillable = [
        'category_id',
        'name',
        'slug',
        'type',
        'price',
        'deposit_amount',
        'stock',
        'specifications',
        'description',
        'is_featured',
        'is_active',
    ];

    /**
     * @var list<string>
     */
    protected $hidden = [
        'embedding',
        'embedding_hash',
    ];

    /**
     * Thông số kỹ thuật dịch sang Tiếng Việt.
     */
    public const SPEC_TRANSLATIONS = [
        'Engine' => 'Động cơ',
        'engine' => 'Động cơ',
        'Horsepower' => 'Công suất tối đa',
        'power' => 'Công suất cực đại',
        'Max_Power_RPM' => 'Công suất cực đại (vòng/phút)',
        'Torque' => 'Mô-men xoắn',
        'torque' => 'Mô-men xoắn cực đại',
        'Max_Torque_RPM' => 'Mô-men xoắn cực đại (vòng/phút)',
        '0-100km/h' => 'Tăng tốc 0-100km/h',
        'Zero_To_Hundred' => 'Tăng tốc 0–100 km/h',
        'acceleration' => 'Tăng tốc (0–100 km/h)',
        '0-60mph' => 'Tăng tốc 0-60mph',
        'Top Speed' => 'Tốc độ tối đa',
        'Top_Speed_KMH' => 'Tốc độ tối đa',
        'top_speed' => 'Tốc độ tối đa',
        'Drivetrain' => 'Hệ dẫn động',
        'Drive_Type' => 'Hệ dẫn động',
        'drivetrain' => 'Hệ dẫn động',
        'Transmission' => 'Hộp số',
        'Transmission_Type' => 'Hộp số',
        'transmission' => 'Hộp số',
        'Fuel Consumption' => 'Tiêu thụ nhiên liệu',
        'fuel_consumption' => 'Tiêu hao nhiên liệu',
        'Range' => 'Quãng đường di chuyển',
        'range' => 'Tầm hoạt động (WLTP)',
        'Battery Capacity' => 'Dung lượng pin',
        'battery' => 'Dung lượng pin',
        'Seat Height' => 'Chiều cao yên',
        'seat_height' => 'Chiều cao yên xe',
        'Dry Weight' => 'Trọng lượng khô',
        'Curb_Weight' => 'Trọng lượng không tải',
        'Weight' => 'Trọng lượng',
        'weight' => 'Trọng lượng',
        'Length_Width_Height' => 'Kích thước (D × R × C)',
        'Wheelbase' => 'Chiều dài cơ sở',
        'Fuel Tank' => 'Dung tích bình xăng',
        'Fuel_Tank_Cap' => 'Dung tích bình xăng',
        'Displacement' => 'Dung tích xy-lanh',
        'Luxury Features' => 'Tiện nghi cao cấp',
        'Material' => 'Chất liệu',
        'material' => 'Chất liệu chế tác',
        'Compatibility' => 'Tương thích dòng xe',
        'compatibility' => 'Tương thích dòng xe',
        'Parts' => 'Thành phần bộ sản phẩm',
        'Warranty' => 'Bảo hành',
        'warranty' => 'Chế độ bảo hành',
        'origin' => 'Xuất xứ chính hãng',
        'Features' => 'Tính năng nổi bật',
        'Sizes' => 'Kích cỡ',
        'Size' => 'Kích thước',
        'Colors' => 'Màu sắc',
        'Color' => 'Màu sắc',
        'Finish' => 'Hoàn thiện bề mặt',
        'Capacity' => 'Dung tích',
        'Storage' => 'Bộ nhớ lưu trữ',
        'Resolution' => 'Độ phân giải',
        'Field_of_View' => 'Góc quay',
        'Protection' => 'Chuẩn bảo vệ',
        'Certification' => 'Chứng nhận an toàn',
        'Shell' => 'Vỏ bảo vệ',
        'Control' => 'Điều khiển',
        'Lock' => 'Khóa an toàn',
        'Zones' => 'Vùng chiếu sáng',
    ];

    /**
     * The attributes that should be cast.
     *
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'type' => VehicleType::class,
            'specifications' => 'array',
            'is_featured' => 'boolean',
            'is_active' => 'boolean',
            'price' => 'integer',
            'deposit_amount' => 'integer',
            'embedding' => 'array',
        ];
    }

    /**
     * Alias accessor for specifications.
     *
     * @return array<string, mixed>
     */
    public function getSpecsAttribute(): array
    {
        return is_array($this->specifications) ? $this->specifications : [];
    }

    /**
     * Get the category that owns the product.
     */
    public function category(): BelongsTo
    {
        return $this->belongsTo(Category::class);
    }

    /**
     * Get the images for the product.
     */
    public function images(): HasMany
    {
        return $this->hasMany(ProductImage::class);
    }

    public function accessoryOrders(): HasMany
    {
        return $this->hasMany(AccessoryOrder::class);
    }

    /**
     * Get the primary image for the product.
     * OPTIMIZED: Loaded as hasOne to save memory in lists.
     */
    public function primaryImage(): HasOne
    {
        return $this->hasOne(ProductImage::class)->ofMany(['is_primary' => 'max', 'id' => 'min']);
    }

    /**
     * Determine whether the product should use accessory-specific public UI.
     */
    public function isAccessory(): bool
    {
        if ($this->type === VehicleType::ACCESSORY) {
            return true;
        }

        $categoryName = Str::lower($this->category?->name ?? '');
        $categorySlug = Str::lower($this->category?->slug ?? '');

        return Str::contains($categoryName, ['phụ kiện', 'phu kien'])
            || Str::contains($categorySlug, ['phu-kien', 'accessory']);
    }

    public function isVehicle(): bool
    {
        return in_array($this->type, [VehicleType::CAR, VehicleType::MOTORBIKE], true);
    }

    public function canTestDrive(): bool
    {
        return $this->isVehicle();
    }

    public function canCompare(): bool
    {
        return $this->isVehicle();
    }

    public function canOrderAccessory(): bool
    {
        return $this->isAccessory();
    }

    /**
     * Resolve the best public image URL without emitting broken storage links.
     */
    public function displayImageUrl(?ProductImage $image = null): string
    {
        $image ??= $this->relationLoaded('primaryImage') ? $this->primaryImage : null;

        if (! $image && $this->relationLoaded('images')) {
            $image = $this->images
                ->sortBy([
                    ['is_primary', 'desc'],
                    ['sort_order', 'asc'],
                ])
                ->first();
        }

        return self::publicImageUrl($image?->path);
    }

    /**
     * Build context-aware image URLs for the public product detail page.
     *
     * @return array{
     *     hero: string,
     *     design: string,
     *     technology: string,
     *     detail: string,
     *     lifestyle: string,
     *     gallery: Collection<int, string>
     * }
     */
    public function detailImageSet(): array
    {
        $images = $this->relationLoaded('images')
            ? $this->images->sortBy('sort_order')->values()
            : collect();

        $urls = $images
            ->map(fn (ProductImage $image): string => $this->displayImageUrl($image))
            ->filter()
            ->unique()
            ->values();

        $primaryImage = $this->relationLoaded('primaryImage') ? $this->primaryImage : null;
        $fallbackUrl = $this->displayImageUrl($primaryImage);

        if ($urls->isEmpty()) {
            $urls = collect([$fallbackUrl]);
        } elseif (! $urls->contains($fallbackUrl)) {
            $urls->prepend($fallbackUrl);
            $urls = $urls->unique()->values();
        }

        $pick = fn (int $index): string => $urls->get($index, $urls->first());

        return [
            'hero' => $fallbackUrl,
            'design' => $pick(1),
            'technology' => $pick(3),
            'detail' => $pick(4),
            'lifestyle' => $pick(5),
            'gallery' => $urls,
        ];
    }

    /**
     * Resolve a stored product image path to a browser-safe URL.
     */
    public static function publicImageUrl(?string $path): string
    {
        $fallbackUrl = asset('images/cars/hero.png');

        if (blank($path)) {
            return $fallbackUrl;
        }

        $path = trim($path);

        if (Str::startsWith($path, ['http://', 'https://'])) {
            return $path;
        }

        $normalizedPath = ltrim($path, '/');

        if (Str::startsWith($normalizedPath, 'storage/')) {
            return file_exists(public_path($normalizedPath))
                ? asset($normalizedPath)
                : $fallbackUrl;
        }

        if (file_exists(public_path($normalizedPath))) {
            return asset($normalizedPath);
        }

        $publicAssetPath = 'images/'.$normalizedPath;

        if (file_exists(public_path($publicAssetPath))) {
            return asset($publicAssetPath);
        }

        if (
            Storage::disk('public')->exists($normalizedPath)
            && file_exists(public_path('storage/'.$normalizedPath))
        ) {
            return Storage::url($normalizedPath);
        }

        return $fallbackUrl;
    }

    /**
     * Resolve a verified local filesystem image path for inline email embedding ($message->embed()).
     */
    public function localImagePath(): ?string
    {
        $this->loadMissing(['primaryImage', 'images']);

        $rawPath = $this->primaryImage?->path ?? $this->images->first()?->path;

        if (! is_string($rawPath) || trim($rawPath) === '') {
            return null;
        }

        $trimmed = trim($rawPath);

        if (Str::startsWith($trimmed, ['http://', 'https://'])) {
            return null;
        }

        $normalized = ltrim($trimmed, '/');
        $candidates = [
            public_path($normalized),
            public_path('images/'.$normalized),
            public_path('storage/'.$normalized),
            storage_path('app/public/'.$normalized),
        ];

        foreach ($candidates as $candidate) {
            if (is_file($candidate) && is_readable($candidate)) {
                return $candidate;
            }
        }

        return null;
    }

    /**
     * Scope a query to only include active products.
     */
    public function scopeActive($query)
    {
        return $query->where('is_active', true);
    }

    /**
     * Scope a query to only include vehicle products (Car and Motorbike).
     */
    public function scopeVehicles($query)
    {
        return $query->whereIn('type', [VehicleType::CAR, VehicleType::MOTORBIKE]);
    }

    /**
     * Generate a unique slug based on the product name.
     */
    public static function generateUniqueSlug(string $name): string
    {
        $slug = Str::slug($name);
        $originalSlug = $slug;
        $count = 1;

        while (static::where('slug', $slug)->exists()) {
            $slug = "{$originalSlug}-{$count}";
            $count++;
        }

        return $slug;
    }

    /**
     * Translate a raw product specification key into a clean Vietnamese showroom label.
     */
    public static function translateSpecKey(string $key): string
    {
        $trimmed = trim($key);

        if ($trimmed === '') {
            return '';
        }

        if (isset(self::SPEC_TRANSLATIONS[$trimmed])) {
            return self::SPEC_TRANSLATIONS[$trimmed];
        }

        static $lowerMap = null;
        if ($lowerMap === null) {
            $lowerMap = [];
            foreach (self::SPEC_TRANSLATIONS as $rawKey => $label) {
                $lowerMap[Str::lower((string) $rawKey)] = $label;
                $lowerMap[Str::lower(str_replace([' ', '-'], '_', (string) $rawKey))] = $label;
            }
        }

        $lowered = Str::lower($trimmed);
        $underscored = Str::lower(str_replace([' ', '-'], '_', $trimmed));

        return $lowerMap[$lowered] ?? $lowerMap[$underscored] ?? Str::headline($trimmed);
    }

    /**
     * Get the translated specifications.
     *
     * @return array<string, string|array<int, string>>
     */
    public function getTranslatedSpecsAttribute(): array
    {
        $translated = [];
        $specs = $this->specifications ?? [];

        foreach ($specs as $key => $value) {
            $translatedKey = self::translateSpecKey((string) $key);
            $translated[$translatedKey] = $value;
        }

        return $translated;
    }

    /**
     * Build structured title and content text for vector embedding generation.
     *
     * @return array{title: string, content: string}
     */
    public function toEmbeddingParts(): array
    {
        $this->loadMissing('category');

        $line = match ($this->type) {
            VehicleType::MOTORBIKE => 'BMW Motorrad (Xe mô tô phân khối lớn)',
            VehicleType::ACCESSORY => 'Phụ kiện chính hãng BMW',
            default => 'Ô tô BMW chính hãng',
        };

        $specsText = collect($this->translated_specs)
            ->map(fn (mixed $value, string $label): string => $label.': '.(is_array($value) ? implode(', ', $value) : (string) $value))
            ->implode('; ');

        $priceText = $this->price !== null
            ? number_format((int) $this->price, 0, ',', '.').' VNĐ'
            : 'Liên hệ showroom';

        $cleanDescription = filled($this->description)
            ? Str::limit(preg_replace('/\s+/', ' ', strip_tags((string) $this->description)) ?? '', 1200)
            : '';

        $segments = array_filter([
            "Dòng sản phẩm: {$line}",
            $this->category?->name ? "Phân khúc: {$this->category->name}" : null,
            "Giá niêm yết: {$priceText}",
            $specsText !== '' ? "Thông số kỹ thuật: {$specsText}" : null,
            $cleanDescription !== '' ? "Mô tả chi tiết: {$cleanDescription}" : null,
        ]);

        return [
            'title' => trim((string) $this->name),
            'content' => implode('. ', $segments),
        ];
    }
}
