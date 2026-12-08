<?php

namespace Tests\Feature;

use App\Ai\Agents\ShowroomAssistant;
use App\Ai\Agents\ShowroomStructuredAssistant;
use App\Enums\VehicleType;
use App\Livewire\AccessoryOrderCalculator;
use App\Models\AccessoryOrder;
use App\Models\Appointment;
use App\Models\Category;
use App\Models\Product;
use App\Models\User;
use App\Providers\AppServiceProvider;
use App\Services\Ai\CloudflareEmbeddingService;
use App\Services\Ai\ShowroomAssistantService;
use App\Services\Ai\StructuredOutputParser;
use App\Services\Cache\ShowroomCacheService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\URL;
use Livewire\Livewire;
use Mockery;
use Tests\TestCase;

class Phase42ProductionGoLiveFixesTest extends TestCase
{
    use RefreshDatabase;

    public function test_cloudflare_proxy_headers_strip_port_443_and_validate_signed_manage_url(): void
    {
        $appointment = Appointment::factory()->create();

        $headers = [
            'X-Forwarded-Proto' => 'https',
            'X-Forwarded-Port' => '443',
            'X-Forwarded-Host' => 'bmwlaravel.tq2.workers.dev',
            'Host' => 'bmwlaravel.tq2.workers.dev:443',
        ];

        $this->withHeaders($headers)
            ->get('/')
            ->assertOk();

        $manageUrl = $appointment->temporaryManageUrl();

        $this->assertStringStartsWith('https://bmwlaravel.tq2.workers.dev/appointments/'.$appointment->id.'/manage', $manageUrl);
        $this->assertStringNotContainsString(':443', $manageUrl);

        $pathAndQuery = (string) parse_url($manageUrl, PHP_URL_PATH).'?'.(string) parse_url($manageUrl, PHP_URL_QUERY);

        // Simulate Cloudflare Visitor JSON header without X-Forwarded-Proto
        $this->withHeaders([
            'CF-Visitor' => '{"scheme":"https"}',
            'X-Forwarded-Port' => '443',
            'X-Forwarded-Host' => 'bmwlaravel.tq2.workers.dev',
            'Host' => 'bmwlaravel.tq2.workers.dev',
        ])->get($pathAndQuery)->assertOk();
    }

    public function test_comma_separated_forwarded_proxy_header_chain_validates_signed_url_without_443(): void
    {
        $appointment = Appointment::factory()->create();

        $chainHeaders = [
            'X-Forwarded-Proto' => 'https, http',
            'X-Forwarded-Port' => '443, 80',
            'X-Forwarded-Host' => 'bmwlaravel.tq2.workers.dev, internal-nginx.local:80',
            'Host' => 'bmwlaravel.tq2.workers.dev',
        ];

        $this->withHeaders($chainHeaders)
            ->get('/')
            ->assertOk();

        $manageUrl = $appointment->temporaryManageUrl();

        $this->assertStringStartsWith('https://bmwlaravel.tq2.workers.dev/appointments/'.$appointment->id.'/manage', $manageUrl);
        $this->assertStringNotContainsString(':443', $manageUrl);

        $pathAndQuery = (string) parse_url($manageUrl, PHP_URL_PATH).'?'.(string) parse_url($manageUrl, PHP_URL_QUERY);

        $this->withHeaders($chainHeaders)
            ->get($pathAndQuery)
            ->assertOk();
    }

    public function test_cli_and_queue_context_forced_app_url_never_appends_443(): void
    {
        $appointment = Appointment::factory()->create();

        try {
            AppServiceProvider::configureForcedUrls('https://bmwlaravel.tq2.workers.dev:443/', true, true);

            $manageUrl = $appointment->temporaryManageUrl();

            $this->assertStringStartsWith('https://bmwlaravel.tq2.workers.dev/appointments/'.$appointment->id.'/manage', $manageUrl);
            $this->assertStringNotContainsString(':443', $manageUrl);

            AppServiceProvider::configureForcedUrls('https://bmwlaravel.tq2.workers.dev', true, true);
            $cleanUrl = $appointment->temporaryManageUrl();

            $this->assertStringStartsWith('https://bmwlaravel.tq2.workers.dev/appointments/'.$appointment->id.'/manage', $cleanUrl);
            $this->assertStringNotContainsString(':443', $cleanUrl);
        } finally {
            URL::forceRootUrl(null);
            URL::forceScheme(null);
        }
    }

    public function test_accessory_order_succeeds_with_database_cache_and_skips_embedding_sync_on_stock_only_update(): void
    {
        $originalCacheStore = config('cache.default');

        config(['cache.default' => 'database']);
        Cache::purge('database');

        try {
            $category = Category::factory()->create([
                'name' => 'Phụ kiện Ô tô',
                'slug' => 'phu-kien-o-to',
            ]);

            $accessory = Product::factory()
                ->for($category)
                ->create([
                    'name' => 'Thảm lót sàn M Performance',
                    'slug' => 'tham-lot-san-m-performance',
                    'type' => VehicleType::ACCESSORY,
                    'price' => 3500000,
                    'stock' => 10,
                    'is_active' => true,
                ]);

            $mockEmbedding = Mockery::mock(CloudflareEmbeddingService::class);
            $mockEmbedding->shouldReceive('isEnabled')->andReturn(true);
            $mockEmbedding->shouldReceive('syncModel')->once();
            $this->app->instance(CloudflareEmbeddingService::class, $mockEmbedding);

            Livewire::test(AccessoryOrderCalculator::class, ['product' => $accessory])
                ->set('quantity', 2)
                ->assertSet('totalAmount', 7000000);

            $versionBefore = app(ShowroomCacheService::class)->catalogVersion();

            $response = $this->post(route('accessory-orders.store', $accessory->slug), [
                'customer_name' => 'Nguyen Test',
                'customer_phone' => '0900000099',
                'customer_address' => '123 Le Loi, Quan 1',
                'customer_email' => 'qthai.289.it@gmail.com',
                'quantity' => 2,
                'notes' => 'Phase 42 verification order',
            ]);

            $response
                ->assertRedirect(route('accessory-orders.create', $accessory->slug))
                ->assertSessionHas('success');

            $accessory->refresh();
            $this->assertSame(8, (int) $accessory->stock);
            $this->assertGreaterThan($versionBefore, app(ShowroomCacheService::class)->catalogVersion());

            $order = AccessoryOrder::query()->latest('id')->firstOrFail();
            $order->load('product');
            $this->assertSame(2, (int) $order->quantity);
            $this->assertSame(7000000, (int) $order->total_amount);

            // Editing name triggers embedding sync exactly once
            $accessory->update(['name' => 'Thảm lót sàn M Performance Cao Cấp']);
        } finally {
            config(['cache.default' => $originalCacheStore]);
            Cache::purge('database');
        }
    }

    public function test_ai_token_ceiling_and_truncated_markdown_sanitizer(): void
    {
        $assistant = app(ShowroomAssistant::class);
        $structuredAssistant = app(ShowroomStructuredAssistant::class);
        $generationConfig = app(StructuredOutputParser::class)->geminiGenerationConfig();

        $this->assertGreaterThanOrEqual(2400, $assistant->maxTokens());
        $this->assertGreaterThanOrEqual(2600, $structuredAssistant->maxTokens());
        $this->assertGreaterThanOrEqual(2600, (int) ($generationConfig['maxOutputTokens'] ?? 0));

        /** @var ShowroomAssistantService $service */
        $service = app(ShowroomAssistantService::class);

        $this->assertSame(
            'Hiện showroom có hai phân khúc ô tô Sedan.',
            $service->sanitizeAndRepairMarkdownLinks('Hiện showroom có hai phân khúc ô tô Sedan và [mô')
        );

        $this->assertSame(
            'Quý khách xem **BMW X5**',
            $service->sanitizeAndRepairMarkdownLinks('Quý khách xem [BMW X5](/catalog/bmw-x5')
        );

        $this->assertSame(
            'Động cơ BMW 330i',
            $service->sanitizeTruncatedMarkdown('Động cơ **BMW 330i')
        );

        $this->assertSame(
            'Công nghệ xDrive',
            $service->sanitizeTruncatedMarkdown('Công nghệ `xDrive')
        );

        $this->assertSame(
            'Tham khảo ngay',
            $service->sanitizeAndRepairMarkdownLinks('Tham khảo []() ngay')
        );
    }

    public function test_vietnamese_spec_labels_compare_sync_bar_clearance_and_admin_redirects(): void
    {
        $category = Category::factory()->create([
            'name' => 'Sedan',
            'slug' => 'sedan',
        ]);

        $carOne = Product::factory()
            ->for($category)
            ->create([
                'name' => 'BMW 330i Sedan',
                'slug' => 'bmw-330i-sedan',
                'type' => VehicleType::CAR,
                'is_active' => true,
                'specifications' => [
                    'Engine' => '2.0L TwinPower Turbo',
                    'Horsepower' => '258 HP',
                    'Drive_Type' => 'Cầu sau (RWD)',
                    'Curb_Weight' => '1.650 kg',
                    'Length_Width_Height' => '4.713 x 1.827 x 1.440 mm',
                ],
            ]);

        $carTwo = Product::factory()
            ->for($category)
            ->create([
                'name' => 'BMW 530i Sedan',
                'slug' => 'bmw-530i-sedan',
                'type' => VehicleType::CAR,
                'is_active' => true,
                'specifications' => [
                    'Drive_Type' => 'Cầu sau (RWD)',
                    'Curb_Weight' => '1.830 kg',
                ],
            ]);

        $this->get(route('products.show', $carOne->slug))
            ->assertOk()
            ->assertSee('Hệ dẫn động')
            ->assertSee('Trọng lượng không tải')
            ->assertSee('Kích thước (D × R × C)')
            ->assertDontSee('Drive_Type')
            ->assertDontSee('Curb_Weight')
            ->assertSee('pr-20 sm:pr-56 lg:pr-64', false);

        $this->get(route('products.compare', ['ids' => "{$carOne->id},{$carTwo->id}"]))
            ->assertOk()
            ->assertSee('Hệ dẫn động')
            ->assertSee('Trọng lượng không tải')
            ->assertDontSee('Drive_Type')
            ->assertDontSee('Curb_Weight')
            ->assertDontSee('Drive Type')
            ->assertDontSee('Curb Weight')
            ->assertSee('bmw_comparison_ids', false);

        $this->get(route('products.compare'))
            ->assertOk()
            ->assertSee('Chọn sản phẩm để so sánh')
            ->assertSee('bmw_comparison_ids', false);

        // Guest redirects cleanly instead of 404
        $this->get('/admin')->assertRedirect();
        $this->get('/admin/dashboard')->assertRedirect();

        $admin = User::factory()->create([
            'role' => User::ROLE_ADMIN,
            'email' => 'admin@bmw.com',
        ]);

        $this->actingAs($admin)
            ->get('/admin')
            ->assertRedirect(route('dashboard'));

        $this->actingAs($admin)
            ->get('/admin/dashboard')
            ->assertRedirect(route('dashboard'));
    }
}
