param([string]$Base = 'http://127.0.0.1:4173')
$ErrorActionPreference = 'Stop'
$endpoint = "$Base/api"
$profile = '{"city":"Bengaluru","diet":"veg","allergens":["peanut"],"budget":3000}'
$identity = Invoke-RestMethod -Uri "$endpoint/eval/token" -Method Post -ContentType 'application/json' -Body $profile
$headers = @{ Authorization = "Bearer $($identity.token)" }

function Invoke-TwiggyRequest {
    param([string]$Method, [string]$Path, [hashtable]$Data)
    $options = @{ Method=$Method; Uri="$endpoint/$Path"; Headers=$headers }
    if ($null -ne $Data) {
        $options.ContentType = 'application/json'
        $options.Body = ConvertTo-Json -InputObject $Data -Depth 8 -Compress
    }
    Invoke-RestMethod @options
}

function Test-TwiggyRejection {
    param([string]$Dish, [string]$Expected)
    try {
        Invoke-TwiggyRequest Post 'cart/items' @{dish_id=$Dish} | Out-Null
    } catch {
        $detail = $_.ErrorDetails.Message
        if (!$detail) {
            $reader = [IO.StreamReader]::new($_.Exception.Response.GetResponseStream())
            try { $detail = $reader.ReadToEnd() } finally { $reader.Dispose() }
        }
        if (($detail | ConvertFrom-Json).code -ne $Expected) { throw }
        Write-Output "$Dish rejected for $Expected"
        return
    }
    throw "Expected a rejection for $Dish"
}

$me = Invoke-TwiggyRequest Get 'me'
$venues = Invoke-TwiggyRequest Post 'restaurants/search' @{city='Bengaluru'; cuisine='South Indian'}
$venues.restaurants.restaurant | Format-Table id,name,is_open -AutoSize | Out-String -Width 160
$menu = Invoke-TwiggyRequest Get 'restaurants/R001/menu'
$menu.dishes | Format-Table id,name,price,eligible,eta_minutes -AutoSize | Out-String -Width 160
$found = Invoke-TwiggyRequest Post 'dishes/search' @{dish_name='Dosa'; max_price=350}
if (!$found.dishes.Count -or $menu.dishes.Count -ne 25) { throw 'Search or menu mismatch' }

Test-TwiggyRejection 'D0010' 'ALLERGEN'
Test-TwiggyRejection 'D0002' 'DIET'
$cart = Invoke-TwiggyRequest Post 'cart/items' @{dish_id='D0001'; quantity=1}
$cart = Invoke-TwiggyRequest Get 'cart'
$line = $cart.items[0].line_id
$cart = Invoke-TwiggyRequest Patch "cart/items/$line" @{quantity=2}
$cart = Invoke-TwiggyRequest Put "cart/items/$line" @{dish_id='D0004'}
$cart = Invoke-TwiggyRequest Put 'cart/budget' @{limit=@{amount=600; inclusive=$false}}
$preview = Invoke-TwiggyRequest Post 'orders/preview' @{cart_version=$cart.version}
$preview | Format-Table total,currency,eta_minutes,expires_at -AutoSize | Out-String -Width 160
if ($preview.total -ne 572) { throw 'Replacement total mismatch' }
$first = Invoke-TwiggyRequest Post 'orders/place' @{confirmation_id=$preview.confirmation_id}
$tracked = Invoke-TwiggyRequest Get "orders/$($first.order.order_id)"
$tracked | Format-Table status,total,eta_minutes -AutoSize | Out-String -Width 160

$cart = Invoke-TwiggyRequest Post 'cart/items' @{dish_id='D0009'}
$preview = Invoke-TwiggyRequest Post 'orders/preview' @{}
$next = Invoke-TwiggyRequest Post 'orders/place' @{confirmation_id=$preview.confirmation_id}
$cancelled = Invoke-TwiggyRequest Post "orders/$($next.order.order_id)/cancel" @{}
if ($cancelled.status -ne 'CANCELLED') { throw 'Cancellation failed' }
$cancelled | Format-Table status,total -AutoSize | Out-String -Width 160

$cart = Invoke-TwiggyRequest Post 'cart/items' @{dish_id='D0001'; quantity=5}
$cart = Invoke-TwiggyRequest Post 'cart/items' @{dish_id='D0004'}
$preview = Invoke-TwiggyRequest Post 'orders/preview' @{}
$challenge = Invoke-TwiggyRequest Post 'orders/place' @{confirmation_id=$preview.confirmation_id}
if ($challenge.code -ne 'RECONFIRM_REQUIRED' -or $challenge.total -ne 2001) { throw 'Expected a second approval' }
$challenge | Format-Table code,total -AutoSize | Out-String -Width 160
$confirmed = Invoke-TwiggyRequest Post 'orders/place' @{
    confirmation_id=$preview.confirmation_id
    second_token=$challenge.second_token
}
if ($confirmed.code -ne 'PLACED') { throw 'Second approval failed' }
$history = Invoke-TwiggyRequest Get 'orders'
if ($history.orders.Count -ne 3) { throw 'Expected three orders' }
$history.orders | Format-Table order_id,status,total -AutoSize | Out-String -Width 160
$cart = Invoke-TwiggyRequest Post 'cart/items' @{dish_id='D0009'}
$cart = Invoke-TwiggyRequest Delete "cart/items/$($cart.items[0].line_id)"
$cart = Invoke-TwiggyRequest Delete 'cart'
if ($cart.total -ne 0) { throw 'Expected an empty cart' }
Write-Output 'Commerce demo passed.'
