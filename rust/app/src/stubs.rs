use crate::app::App;
use crate::menu::Item;
use crate::studies::AlertSource;

impl App {
    pub fn new_alert(&mut self, _symbol: &str, _source: AlertSource, _price: Option<f64>) {}
    pub fn edit_alert(&mut self, _id: &str) {}
    pub fn edit_bell(&mut self, _drawing: &str) {}
    pub fn new_price_alert(&mut self, _price: Option<f64>) {}
    pub fn edit_portfolio_alert(&mut self) {}
    pub fn open_notifiers(&mut self) {}
    pub fn open_studies(&mut self, _on: Option<&str>) {}
    pub fn open_study_settings(&mut self, _id: u64, _uid: &str) {}
    pub fn open_seasonals(&mut self, _id: u64) {}
    pub fn open_options(&mut self, _id: u64) {}
    pub fn sync_options(&mut self, _id: u64) {}
    pub fn open_yields(&mut self) {}
    pub fn open_stock_calendar(&mut self) {}
    pub fn open_heatmap(&mut self) {}
    pub fn open_keys(&mut self) {}
    pub fn open_health(&mut self) {}
    pub fn open_chart_settings(&mut self) {}
    pub fn open_report(&mut self, _id: u64) {}
    pub fn report_changed(&mut self, _id: u64) {}
    pub fn back_up(&mut self) {}
    pub fn ask_backup(&mut self) {}
    pub fn watch_items(&self, _symbol: &str) -> Vec<Item> {
        Vec::new()
    }
    pub fn drawings_selected(&mut self, _ids: Vec<String>) {}
    pub fn rebuild_scripts(&mut self) {}
    pub fn portfolio_changed(&mut self) {}
}
